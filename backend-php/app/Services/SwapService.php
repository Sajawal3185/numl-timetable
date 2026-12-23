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
 * decline, approve, reject, cancel, list. A swap EXCHANGES the day and times of
 * two classes; each keeps its own teacher, section and room.
 *
 * The flow (web_hod.docx R33-R36, answers of 18 Dec):
 *   1. A teacher, HOD or coordinator asks to swap one of their own classes.
 *      The other class's teacher is told, by name; nobody else (Q9).
 *   2. That teacher accepts or declines (a decline ends it, Q4b). If they have
 *      no account the step is skipped (Q4a).
 *   3. The coordinator of the requester's department approves (only once
 *      accepted) or rejects (any time, Q4c). A swap the coordinator is part of
 *      (theirs, or with their class) is decided by the department's HOD
 *      instead (Q6). An admin decides any (Q5). Nobody decides their own.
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

    /**
     * Only the teacher who owns the class, whatever teaching role they have
     * (an imported class may have no teacher: nobody owns it).
     */
    public static function canRequest(User $user, TimetableEntry $entry): bool
    {
        return in_array(Roles::of($user), Roles::TEACHING, true)
            && $entry->teacher !== null && $entry->teacher->user_id === $user->id;
    }

    /**
     * Never someone the swap is about (the requester, or the other class's
     * teacher). An admin decides any. Otherwise the requester's department
     * decides: its coordinator, or its HOD when the coordinator is part of the
     * swap (Q6). A department has one coordinator, so "the coordinator is part
     * of it" means one of the two people is a coordinator of that department.
     */
    public static function canDecide(User $user, SwapRequest $swap): bool
    {
        $parties = self::parties($swap);
        if (in_array($user->id, array_keys($parties), true)) {
            return false;
        }
        if (Roles::of($user) === Roles::ADMIN) {
            return true;
        }
        $department = $swap->requester->department_id;
        if ($department === null || $user->department_id !== $department) {
            return false;
        }
        $coordinatorIsPart = collect($parties)->contains(
            fn (User $p) => Roles::of($p) === Roles::COORDINATOR && $p->department_id === $department);

        return match (Roles::of($user)) {
            Roles::COORDINATOR => ! $coordinatorIsPart,
            Roles::HOD => $coordinatorIsPart,
            default => false,
        };
    }

    /**
     * Who in the requester's department decides (an admin always may):
     * "coordinator", "hod" when the coordinator is part of the swap (Q6), or
     * "admin" when the HOD is part of it too (nobody decides their own).
     */
    public static function decider(SwapRequest $swap): string
    {
        $department = $swap->requester?->department_id;
        $roles = collect(self::parties($swap))->filter(fn (User $p) => $p->department_id === $department)
            ->map(fn (User $p) => Roles::of($p));

        return match (true) {
            $roles->contains(Roles::COORDINATOR) && $roles->contains(Roles::HOD) => 'admin',
            $roles->contains(Roles::COORDINATOR) => 'hod',
            default => 'coordinator',
        };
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
            $pending = SwapRequest::where('status', 'pending')
                ->where(fn ($q) => $q->whereIn('entry_id', [$entryId, $targetEntryId])->orWhereIn('target_entry_id', [$entryId, $targetEntryId]))
                ->exists();
            if ($pending) {
                abort(409, 'A pending swap request already exists for one of these classes');
            }

            [$entry, $target] = [$entries[$entryId], $entries[$targetEntryId]];
            self::refuseSameClass($entry, $target);
            self::refuseSameSlot($entry, $target);
            $swap = SwapRequest::create([
                'requester_teacher_id' => $entry->teacher_id,   // the requester owns `entry`
                'entry_id' => $entryId, 'target_entry_id' => $targetEntryId,
                'status' => 'pending', 'reason' => $reason,
            ]);
            // Q9: the other teacher only (R45: by name, the HOD included); no account, nobody
            if ($asked = $swap->targetUserId()) {
                Notifier::notifyMany([$asked], 'swap_requested', sprintf(
                    '%s wants to swap their %s with your %s. Accept or decline it on Swap Requests.',
                    $entry->teacher->name, self::describe($entry), self::describe($target)), $swap->id);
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
            if ($swap->stage() === 'awaiting_teacher') {   // R35: the other teacher first
                abort(409, "{$target->teacher->name} has not accepted this swap yet");
            }
            self::refuseSameClass($entry, $target);   // requests made before this check existed
            if ($hard = ConflictChecker::hard(self::previewConflicts($entry, $target))) {
                throw new ApiException(409, ['message' => self::CONFLICT_MESSAGE, 'conflicts' => $hard]);
            }

            // The HODs' line names the classes as they were before the exchange.
            $hodMessage = sprintf('%s swapped a class with %s: %s and %s.', $entry->teacher?->name ?? 'A teacher',
                $target->teacher?->name ?? 'a teacher', self::slot($entry), self::slot($target));

            // Exchange the times; record the decision.
            $old = $entry->only(['day_of_week', 'start_time', 'end_time']);
            $entry->update($target->only(['day_of_week', 'start_time', 'end_time']));
            $target->update($old);
            $swap->update(['status' => 'approved', 'decided_by' => $approver->id, 'decided_at' => now('UTC'), 'decision_note' => $note]);

            self::notify($entry, $target, 'swap_approved', $swap->id,
                "Swap request #{$swap->id} was approved and the timetable has been updated.");
            // R41: the HODs of both sections' departments hear it once it has happened
            Notifier::notifyMany(Notifier::hodUserIds([$entry->section?->department_id, $target->section?->department_id],
                Notifier::teacherUserIds([$entry->teacher_id, $target->teacher_id])), 'swap_approved', $hodMessage, $swap->id);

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
            // the two teachers; students never heard of the request (Q9)
            Notifier::notifyMany(Notifier::teacherUserIds([$swap->entry->teacher_id, $swap->targetEntry->teacher_id]),
                'swap_rejected', "Swap request #{$swap->id} was rejected.", $swap->id);

            return $swap;
        });
    }

    /** The other class's teacher agrees; the swap then waits for the decider (R35). */
    public static function accept(int $swapId, User $user): SwapRequest
    {
        return DB::transaction(function () use ($swapId, $user) {
            $swap = self::lockPendingSwap($swapId);
            self::mustBeTheOtherTeacher($swap, $user);
            if ($swap->target_accepted_by === $user->id) {
                abort(409, 'You have already accepted this swap');
            }
            $swap->update(['target_accepted_by' => $user->id, 'target_accepted_at' => now('UTC')]);
            $decider = ['coordinator' => 'coordinator', 'hod' => 'HOD', 'admin' => 'admin'][self::decider($swap)];
            Notifier::notifyMany(Notifier::teacherUserIds([$swap->requester_teacher_id]), 'swap_requested',
                "{$user->name} accepted your swap request #{$swap->id}. It now waits for the {$decider}'s approval.", $swap->id);

            return $swap;
        });
    }

    /** The other class's teacher says no: the request ends (Q4b). */
    public static function decline(int $swapId, User $user, ?string $note): SwapRequest
    {
        return DB::transaction(function () use ($swapId, $user, $note) {
            $swap = self::lockPendingSwap($swapId);
            self::mustBeTheOtherTeacher($swap, $user);
            $swap->update(['status' => 'rejected', 'target_declined_at' => now('UTC'),
                'decided_by' => $user->id, 'decided_at' => now('UTC'), 'decision_note' => $note]);
            Notifier::notifyMany(Notifier::teacherUserIds([$swap->requester_teacher_id]), 'swap_rejected',
                "{$user->name} declined your swap request #{$swap->id}.".($note ? " Their note: $note" : ''), $swap->id);

            return $swap;
        });
    }

    /** The requester only, and only while it is still pending. */
    public static function cancel(int $swapId, User $user): SwapRequest
    {
        return DB::transaction(function () use ($swapId, $user) {
            $swap = self::lockSwap($swapId);
            if ($swap->requester->user_id !== $user->id) {
                abort(403, 'Only the requester can cancel this swap request');
            }
            self::refuseDecided($swap);
            $swap->update(['status' => 'cancelled']);

            return $swap;
        });
    }

    /**
     * scope "mine": the requests they made. "to_me": the requests about a class
     * they teach (to accept or decline). "to_decide": the pending requests they
     * may decide (canDecide): a coordinator's department's, a HOD's
     * department's that the coordinator is part of (Q6), an admin's all.
     * No scope: "mine" for a teacher, "to_decide" for the others.
     *
     * @return Collection<int, SwapRequest>
     */
    public static function listFor(User $user, ?string $scope = null): Collection
    {
        $role = Roles::of($user);
        if (! in_array($role, Roles::STAFF, true)) {
            abort(403, 'Not allowed to list swap requests');
        }
        $scope ??= $role === Roles::TEACHER ? 'mine' : 'to_decide';
        $query = SwapRequest::query()->with(['requester', 'targetEntry.teacher'])->orderByDesc('created_at')->orderByDesc('id');
        $teacherId = $user->teacher?->id;

        return match ($scope) {
            'mine' => $teacherId ? $query->where('requester_teacher_id', $teacherId)->get() : collect(),
            'to_me' => $teacherId
                ? $query->whereHas('targetEntry', fn ($q) => $q->where('teacher_id', $teacherId))
                    ->where('requester_teacher_id', '!=', $teacherId)->get()
                : collect(),
            'to_decide' => $role === Roles::TEACHER ? collect() : $query->where('status', 'pending')
                ->when($role !== Roles::ADMIN, fn ($q) => $q->whereHas('requester', fn ($r) => $r->where('department_id', $user->department_id)))
                ->get()->filter(fn (SwapRequest $s) => self::canDecide($user, $s))->values(),
        };
    }

    // ------------------------------------------------------------------ helpers

    /**
     * The accounts a swap is about, keyed by id: the requester and the other
     * class's teacher (either may have no account).
     *
     * @return array<int, User>
     */
    private static function parties(SwapRequest $swap): array
    {
        $ids = array_filter([$swap->requester?->user_id, $swap->targetEntry?->teacher?->user_id]);

        return User::whereIn('id', $ids)->get()->keyBy('id')->all();
    }

    private static function mustBeTheOtherTeacher(SwapRequest $swap, User $user): void
    {
        if ($swap->targetUserId() !== $user->id) {
            abort(403, 'Only the teacher of the other class can accept or decline this swap');
        }
    }

    /** "SE301 class on Monday 09:00-10:00" */
    /** "SE301, Monday 09:00-10:00" */
    private static function slot(TimetableEntry $e): string
    {
        return ltrim(sprintf('%s, %s %s-%s', $e->course?->code ?? '', $e->day_of_week,
            substr((string) Fmt::time($e->start_time), 0, 5), substr((string) Fmt::time($e->end_time), 0, 5)), ', ');
    }

    private static function describe(TimetableEntry $e): string
    {
        return ltrim(sprintf('%s class on %s %s-%s', $e->course?->code ?? '', $e->day_of_week,
            substr((string) Fmt::time($e->start_time), 0, 5), substr((string) Fmt::time($e->end_time), 0, 5)));
    }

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
}
