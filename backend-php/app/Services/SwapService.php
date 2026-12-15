<?php

namespace App\Services;

use App\Exceptions\ApiException;
use App\Models\Room;
use App\Models\SwapRequest;
use App\Models\TimetableEntry;
use App\Models\User;
use App\Support\Fmt;
use App\Support\Roles;
use Illuminate\Support\Collection;
use Illuminate\Support\Facades\DB;

/**
 * The swap workflow (backend/app/services/swap_service.py): create, accept,
 * decline, approve, reject, cancel, list. A swap EXCHANGES the day and times
 * of two classes; each keeps its own teacher, section and room.
 *
 * Flow (teacher consent, 16 Dec):
 *   teacher A requests -> waiting_teacher -> teacher B accepts -> pending
 *   -> HOD / coordinator / admin approves -> approved (timetable changes).
 *   B may decline (declined); an approver may reject (rejected); A may cancel
 *   while it is still open (cancelled). When the other class has no teacher
 *   with a login, or is A's own class, there is nobody to ask: it starts at
 *   pending; the same when that teacher is a HOD or coordinator (approving
 *   is their agreement). Students hear only about an approved swap.
 *
 * Every change runs in one transaction that first locks the rows it reads
 * (FOR UPDATE: the swap, then the two entries in id order, then their rooms),
 * so two people deciding at the same moment can't both win, and a clash is
 * re-checked with nothing able to change underneath. A failure anywhere
 * (abort() included) rolls everything back, notifications too.
 */
final class SwapService
{
    public const CONFLICT_MESSAGE = 'Swap would cause scheduling conflicts';

    /** The two classes as they would be after the swap: a at b's time, b at a's. */
    public static function swapSlots(TimetableEntry $a, TimetableEntry $b): array
    {
        return [ConflictChecker::slot($a, $b), ConflictChecker::slot($b, $a)];
    }

    /** Request-time preview; approve() checks again under lock. */
    public static function previewConflicts(TimetableEntry $a, TimetableEntry $b): array
    {
        return ConflictChecker::check(self::swapSlots($a, $b), [$a->id, $b->id]);
    }

    /** Only the teacher who owns the class (an imported class may have no teacher: nobody owns it). */
    public static function canRequest(User $user, TimetableEntry $entry): bool
    {
        return $user->role === Roles::TEACHER && $entry->teacher !== null && $entry->teacher->user_id === $user->id;
    }

    /**
     * An admin, or the HOD or coordinator of the requester's department; never the
     * requester themselves.
     */
    public static function canDecide(User $user, SwapRequest $swap): bool
    {
        $requester = $swap->requester;
        if ($requester->user_id === $user->id) {
            return false;
        }

        return Roles::managesDepartment($user, $requester->department_id);
    }

    public static function create(int $entryId, int $targetEntryId, ?string $reason): SwapRequest
    {
        return DB::transaction(function () use ($entryId, $targetEntryId, $reason) {
            // Locking both entries stops two requests at once from both passing the
            // "no pending request" check (MySQL has no partial unique index for it).
            $entries = self::lockEntries([$entryId, $targetEntryId]);
            if ($entries->count() !== 2) {
                abort(404, 'Timetable entry not found');
            }
            $open = SwapRequest::whereIn('status', SwapRequest::OPEN)
                ->where(fn ($q) => $q->whereIn('entry_id', [$entryId, $targetEntryId])->orWhereIn('target_entry_id', [$entryId, $targetEntryId]))
                ->exists();
            if ($open) {
                abort(409, 'A pending swap request already exists for one of these classes');
            }

            [$entry, $target] = [$entries[$entryId], $entries[$targetEntryId]];
            self::refuseSameClass($entry, $target);
            self::refuseSameSlot($entry, $target);
            $otherUserId = self::otherTeacherUserId($entry, $target);
            $swap = SwapRequest::create([
                'requester_teacher_id' => $entry->teacher_id,   // the requester owns `entry`
                'entry_id' => $entryId, 'target_entry_id' => $targetEntryId,
                'status' => $otherUserId === null ? 'pending' : 'waiting_teacher', 'reason' => $reason,
            ]);
            if ($otherUserId !== null) {
                Notifier::notifyMany([$otherUserId], 'swap_requested',
                    self::teacherName($entry)." asked to swap their class ".self::classText($entry)
                    ." with your class ".self::classText($target)
                    .". Accept or decline it on Swap Requests (request #{$swap->id}).", $swap->id);
            }

            return $swap;
        });
    }

    public static function approve(int $swapId, User $approver, ?string $note): SwapRequest
    {
        return DB::transaction(function () use ($swapId, $approver, $note) {
            $swap = self::lockPendingSwap($swapId);
            $entries = self::lockEntries([$swap->entry_id, $swap->target_entry_id]);
            if ($entries->count() !== 2) {
                abort(404, 'Timetable entry no longer exists');
            }
            Room::whereIn('id', $entries->pluck('room_id')->filter()->all())->orderBy('id')->lockForUpdate()->get();

            if (! self::canDecide($approver, $swap)) {
                abort(403, 'You may not decide this swap request');
            }
            [$entry, $target] = [$entries[$swap->entry_id], $entries[$swap->target_entry_id]];
            self::refuseSameClass($entry, $target);   // requests made before this check existed
            if ($hard = ConflictChecker::hard(self::previewConflicts($entry, $target))) {
                throw new ApiException(409, ['message' => self::CONFLICT_MESSAGE, 'conflicts' => $hard]);
            }

            // Exchange the times; record the decision.
            $old = $entry->only(['day_of_week', 'start_time', 'end_time']);
            $entry->update($target->only(['day_of_week', 'start_time', 'end_time']));
            $target->update($old);
            $swap->update(['status' => 'approved', 'decided_by' => $approver->id, 'decided_at' => now('UTC'), 'decision_note' => $note]);

            self::notify($entry, $target, 'swap_approved', $swap->id,
                "Swap request #{$swap->id} was approved and the timetable has been updated.");

            return $swap;
        });
    }

    public static function reject(int $swapId, User $decider, string $note): SwapRequest
    {
        return DB::transaction(function () use ($swapId, $decider, $note) {
            $swap = self::lockPendingSwap($swapId);
            if (! self::canDecide($decider, $swap)) {
                abort(403, 'You may not decide this swap request');
            }
            $swap->update(['status' => 'rejected', 'decided_by' => $decider->id, 'decided_at' => now('UTC'), 'decision_note' => $note]);
            self::notifyTeachers($swap->entry, $swap->targetEntry, 'swap_rejected', $swap->id,
                "Swap request #{$swap->id} was rejected: {$note}");

            return $swap;
        });
    }

    /** Teacher B (the other class's teacher) agrees: the request goes to the approvers. */
    public static function accept(int $swapId, User $user): SwapRequest
    {
        return DB::transaction(function () use ($swapId, $user) {
            $swap = self::lockWaitingSwap($swapId, $user);
            $swap->update(['status' => 'pending']);
            Notifier::notifyMany(self::requesterUserIds($swap), 'swap_accepted',
                self::teacherName($swap->targetEntry)." accepted swap request #{$swap->id}. It now waits for department approval.", $swap->id);

            return $swap;
        });
    }

    /** Teacher B refuses: the request ends here, nothing changes. */
    public static function decline(int $swapId, User $user, ?string $note): SwapRequest
    {
        return DB::transaction(function () use ($swapId, $user, $note) {
            $swap = self::lockWaitingSwap($swapId, $user);
            $swap->update(['status' => 'declined', 'decided_by' => $user->id, 'decided_at' => now('UTC'), 'decision_note' => $note]);
            Notifier::notifyMany(self::requesterUserIds($swap), 'swap_declined',
                self::teacherName($swap->targetEntry)." declined swap request #{$swap->id}".($note ? ": {$note}" : '.'), $swap->id);

            return $swap;
        });
    }

    /** The requester only, while it is still open (waiting for the other teacher or for approval). */
    public static function cancel(int $swapId, User $user): SwapRequest
    {
        return DB::transaction(function () use ($swapId, $user) {
            $swap = self::lockSwap($swapId);
            if ($swap->requester->user_id !== $user->id) {
                abort(403, 'Only the requester can cancel this swap request');
            }
            if (! in_array($swap->status, SwapRequest::OPEN, true)) {
                abort(409, "Swap request is already {$swap->status}");
            }
            $wasWaiting = $swap->status === 'waiting_teacher';
            $swap->update(['status' => 'cancelled']);
            $other = self::otherTeacherUserId($swap->entry, $swap->targetEntry);
            if ($other !== null) {
                Notifier::notifyMany([$other], 'swap_cancelled',
                    "Swap request #{$swap->id} was cancelled by ".self::teacherName($swap->entry).'.'
                    .($wasWaiting ? ' You no longer need to answer it.' : ''), $swap->id);
            }

            return $swap;
        });
    }

    /**
     * Teachers: the requests they sent and the ones sent to them (their class is
     * the other one). HOD and coordinator: the pending requests of their
     * department. Admin: every pending request (an admin has no department).
     * Requests still waiting for the other teacher are not shown to approvers.
     *
     * @return Collection<int, SwapRequest>
     */
    public static function listFor(User $user): Collection
    {
        $query = SwapRequest::query()->orderByDesc('created_at')->orderByDesc('id');

        return match ($user->role) {
            Roles::TEACHER => $user->teacher
                ? $query->where(fn ($q) => $q->where('requester_teacher_id', $user->teacher->id)
                    ->orWhereHas('targetEntry', fn ($t) => $t->where('teacher_id', $user->teacher->id)))->get()
                : collect(),
            Roles::HOD, Roles::COORDINATOR => $query->where('status', 'pending')
                ->whereHas('requester', fn ($q) => $q->where('department_id', $user->department_id))->get(),
            Roles::ADMIN => $query->where('status', 'pending')->get(),
            default => abort(403, 'Not allowed to list swap requests'),
        };
    }

    // ------------------------------------------------------------------ helpers

    /** @return Collection<int, TimetableEntry> keyed by id, locked in ascending id order (no deadlocks) */
    private static function lockEntries(array $ids): Collection
    {
        return TimetableEntry::whereIn('id', $ids)->orderBy('id')->lockForUpdate()->get()->keyBy('id');
    }

    private static function lockSwap(int $swapId): SwapRequest
    {
        return SwapRequest::whereKey($swapId)->lockForUpdate()->first() ?? abort(404, 'Swap request not found');
    }

    private static function lockPendingSwap(int $swapId): SwapRequest
    {
        $swap = self::lockSwap($swapId);
        self::refuseDecided($swap);

        return $swap;
    }

    private static function refuseDecided(SwapRequest $swap): void
    {
        if ($swap->status === 'waiting_teacher') {
            abort(409, 'The other teacher has not accepted this swap request yet');
        }
        if ($swap->status !== 'pending') {
            abort(409, "Swap request is already {$swap->status}");   // stops a double approval
        }
    }

    /**
     * Two sessions of one class: swapping them changes nothing, and the update
     * would trip uq_timetable_term_sec_course_slot_grp halfway through.
     */
    private static function refuseSameClass(TimetableEntry $a, TimetableEntry $b): void
    {
        if ($a->term === $b->term && $a->section_id === $b->section_id
            && $a->course_id === $b->course_id && $a->group_label === $b->group_label) {
            abort(400, 'Both classes are the same course for the same section; nothing to swap');
        }
    }

    /**
     * A swap exchanges day and times only: two classes already at the same day
     * and times would come out exactly as they went in.
     */
    private static function refuseSameSlot(TimetableEntry $a, TimetableEntry $b): void
    {
        if ($a->day_of_week === $b->day_of_week
            && Fmt::time($a->start_time) === Fmt::time($b->start_time)
            && Fmt::time($a->end_time) === Fmt::time($b->end_time)) {
            abort(400, 'Both classes are already on the same day and time; swapping them changes nothing');
        }
    }

    private static function notify(TimetableEntry $a, TimetableEntry $b, string $type, int $swapId, string $message): void
    {
        Notifier::notifyMany(Notifier::recipientsForSwap($a, $b), $type, $message, $swapId);
    }

    /** Both teachers, no students (nothing changed for the students). */
    private static function notifyTeachers(TimetableEntry $a, TimetableEntry $b, string $type, int $swapId, string $message): void
    {
        Notifier::notifyMany(Notifier::recipientsForEntries([$a->teacher_id, $b->teacher_id], []), $type, $message, $swapId);
    }

    /** A request waiting for its other teacher, and $user is that teacher. */
    private static function lockWaitingSwap(int $swapId, User $user): SwapRequest
    {
        $swap = self::lockSwap($swapId);
        $target = $swap->targetEntry;
        if ($target === null || $target->teacher === null || $target->teacher->user_id !== $user->id) {
            abort(403, 'Only the teacher of the other class can answer this swap request');
        }
        if ($swap->status !== 'waiting_teacher') {
            abort(409, "Swap request is already {$swap->status}");
        }

        return $swap;
    }

    /**
     * The login of the other class's teacher, who must agree first; null when
     * there is nobody to ask: no teacher, no login yet, the requester's own
     * class, or a teacher who is a HOD / coordinator (they see the request on
     * Swap Approvals, and approving it is their agreement).
     */
    private static function otherTeacherUserId(?TimetableEntry $entry, ?TimetableEntry $target): ?int
    {
        $other = $target?->teacher;
        if ($other === null || $other->user_id === null || $other->id === $entry?->teacher_id) {
            return null;
        }
        if (User::whereKey($other->user_id)->value('role') !== Roles::TEACHER) {
            return null;
        }

        return (int) $other->user_id;
    }

    /** @return list<int> */
    private static function requesterUserIds(SwapRequest $swap): array
    {
        $uid = $swap->requester?->user_id;

        return $uid === null ? [] : [(int) $uid];
    }

    private static function teacherName(?TimetableEntry $e): string
    {
        return $e?->teacher?->name ?? 'A teacher';
    }

    /** "SE301 (Monday 08:30-10:00)" */
    private static function classText(TimetableEntry $e): string
    {
        return ($e->course?->code ?? 'class #'.$e->id)
            .' ('.$e->day_of_week.' '.substr(Fmt::time($e->start_time), 0, 5).'-'.substr(Fmt::time($e->end_time), 0, 5).')';
    }
}