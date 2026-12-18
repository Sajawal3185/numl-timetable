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
 * The swap workflow: create, approve, reject, cancel, list.
 *
 * A swap EXCHANGES the day and times of two classes;
 * each keeps its own teacher, section and room.
 *
 * Every change runs in one transaction that first locks the rows it reads,
 * so two people deciding at the same moment can't both win.
 */
final class SwapService
{
    public const CONFLICT_MESSAGE = 'Swap would cause scheduling conflicts';

    /** The two classes as they would be after the swap: a at b's time, b at a's. */
    public static function swapSlots(TimetableEntry $a, TimetableEntry $b): array
    {
        return [
            ConflictChecker::slot($a, $b),
            ConflictChecker::slot($b, $a)
        ];
    }

    /** Request-time preview; approve() checks again under lock. */
    public static function previewConflicts(TimetableEntry $a, TimetableEntry $b): array
    {
        return ConflictChecker::check(
            self::swapSlots($a, $b),
            [$a->id, $b->id]
        );
    }

    /**
     * Teachers and HODs may request a swap only for a class they personally own.
     * An imported class with no teacher has no owner.
     */
    public static function canRequest(User $user, TimetableEntry $entry): bool
    {
        return in_array($user->role, [Roles::TEACHER, Roles::HOD], true)
            && $entry->teacher !== null
            && (int) $entry->teacher->user_id === (int) $user->id;
    }

    /**
     * Only an admin or coordinator of the requester's department may decide.
     * HODs cannot approve or reject swap requests.
     * A requester can never decide their own request.
     */
    public static function canDecide(User $user, SwapRequest $swap): bool
    {
        if (
            $user->role === Roles::HOD
            || $swap->requester->user_id === $user->id
        ) {
            return false;
        }

        return in_array($user->role, [Roles::COORDINATOR, Roles::ADMIN], true)
            && Roles::managesDepartment(
                $user,
                $swap->requester->department_id
            );
    }

    public static function create(
        int $entryId,
        int $targetEntryId,
        ?string $reason
    ): SwapRequest {
        return DB::transaction(function () use (
            $entryId,
            $targetEntryId,
            $reason
        ) {
            // Lock both entries to prevent duplicate pending requests.
            $entries = self::lockEntries([$entryId, $targetEntryId]);

            if ($entries->count() !== 2) {
                abort(404, 'Timetable entry not found');
            }

            $pending = SwapRequest::where('status', 'pending')
                ->where(function ($q) use ($entryId, $targetEntryId) {
                    $q->whereIn('entry_id', [$entryId, $targetEntryId])
                        ->orWhereIn(
                            'target_entry_id',
                            [$entryId, $targetEntryId]
                        );
                })
                ->exists();

            if ($pending) {
                abort(
                    409,
                    'A pending swap request already exists for one of these classes'
                );
            }

            [$entry, $target] = [
                $entries[$entryId],
                $entries[$targetEntryId]
            ];

            self::refuseSameClass($entry, $target);
            self::refuseSameSlot($entry, $target);

            $swap = SwapRequest::create([
                'requester_teacher_id' => $entry->teacher_id,
                'entry_id' => $entryId,
                'target_entry_id' => $targetEntryId,
                'status' => 'pending',
                'reason' => $reason,
            ]);

            self::notify(
                $entry,
                $target,
                'swap_requested',
                $swap->id,
                "Swap request #{$swap->id} has been submitted for approval."
            );

            return $swap;
        });
    }

    public static function approve(
        int $swapId,
        User $approver,
        ?string $note
    ): SwapRequest {
        return DB::transaction(function () use (
            $swapId,
            $approver,
            $note
        ) {
            $swap = self::lockPendingSwap($swapId);

            $entries = self::lockEntries([
                $swap->entry_id,
                $swap->target_entry_id
            ]);

            if ($entries->count() !== 2) {
                abort(404, 'Timetable entry no longer exists');
            }

            Room::whereIn(
                'id',
                $entries->pluck('room_id')->filter()->all()
            )->orderBy('id')->lockForUpdate()->get();

            if (!self::canDecide($approver, $swap)) {
                abort(403, 'You may not decide this swap request');
            }

            [$entry, $target] = [
                $entries[$swap->entry_id],
                $entries[$swap->target_entry_id]
            ];

            self::refuseSameClass($entry, $target);

            if ($hard = ConflictChecker::hard(
                self::previewConflicts($entry, $target)
            )) {
                throw new ApiException(409, [
                    'message' => self::CONFLICT_MESSAGE,
                    'conflicts' => $hard
                ]);
            }

            // Exchange the times; record the decision.
            $old = $entry->only([
                'day_of_week',
                'start_time',
                'end_time'
            ]);

            $entry->update(
                $target->only([
                    'day_of_week',
                    'start_time',
                    'end_time'
                ])
            );

            $target->update($old);

            $swap->update([
                'status' => 'approved',
                'decided_by' => $approver->id,
                'decided_at' => now('UTC'),
                'decision_note' => $note
            ]);

            self::notify(
                $entry,
                $target,
                'swap_approved',
                $swap->id,
                "Swap request #{$swap->id} was approved and the timetable has been updated."
            );

            return $swap;
        });
    }

    public static function reject(
        int $swapId,
        User $decider,
        string $note
    ): SwapRequest {
        return DB::transaction(function () use (
            $swapId,
            $decider,
            $note
        ) {
            $swap = self::lockPendingSwap($swapId);

            if (!self::canDecide($decider, $swap)) {
                abort(403, 'You may not decide this swap request');
            }

            $swap->update([
                'status' => 'rejected',
                'decided_by' => $decider->id,
                'decided_at' => now('UTC'),
                'decision_note' => $note
            ]);

            self::notify(
                $swap->entry,
                $swap->targetEntry,
                'swap_rejected',
                $swap->id,
                "Swap request #{$swap->id} was rejected."
            );

            return $swap;
        });
    }

    /** The requester only, and only while it is still pending. */
    public static function cancel(int $swapId, User $user): SwapRequest
    {
        return DB::transaction(function () use ($swapId, $user) {
            $swap = self::lockSwap($swapId);

            if ($swap->requester->user_id !== $user->id) {
                abort(
                    403,
                    'Only the requester can cancel this swap request'
                );
            }

            self::refuseDecided($swap);

            $swap->update([
                'status' => 'cancelled'
            ]);

            return $swap;
        });
    }

    /**
     * Teachers and HODs: their own requests, including all statuses.
     * Coordinators: pending requests from their department.
     * Admins: all pending requests.
     *
     * @return Collection<int, SwapRequest>
     */
    public static function listFor(User $user): Collection
    {
        $query = SwapRequest::query()
            ->orderByDesc('created_at')
            ->orderByDesc('id');

        return match ($user->role) {
            Roles::TEACHER, Roles::HOD => $user->teacher
                ? $query->where(
                    'requester_teacher_id',
                    $user->teacher->id
                )->get()
                : collect(),

            Roles::COORDINATOR => $query
                ->where('status', 'pending')
                ->whereHas(
                    'requester',
                    fn ($q) => $q->where(
                        'department_id',
                        $user->department_id
                    )
                )
                ->get(),

            Roles::ADMIN => $query
                ->where('status', 'pending')
                ->get(),

            default => abort(
                403,
                'Not allowed to list swap requests'
            ),
        };
    }

    // ------------------------------------------------------------------
    // Helpers
    // ------------------------------------------------------------------

    /** @return Collection<int, TimetableEntry> keyed by id, locked in ascending id order */
    private static function lockEntries(array $ids): Collection
    {
        return TimetableEntry::whereIn('id', $ids)
            ->orderBy('id')
            ->lockForUpdate()
            ->get()
            ->keyBy('id');
    }

    private static function lockSwap(int $swapId): SwapRequest
    {
        return SwapRequest::whereKey($swapId)
            ->lockForUpdate()
            ->first()
            ?? abort(404, 'Swap request not found');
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
            abort(409, "Swap request is already {$swap->status}");
        }
    }

    /**
     * Two sessions of one class: swapping them changes nothing.
     */
    private static function refuseSameClass(
        TimetableEntry $a,
        TimetableEntry $b
    ): void {
        if (
            $a->term === $b->term
            && $a->section_id === $b->section_id
            && $a->course_id === $b->course_id
            && $a->group_label === $b->group_label
        ) {
            abort(
                400,
                'Both classes are the same course for the same section; nothing to swap'
            );
        }
    }

    /**
     * A swap of classes already at the same day and times changes nothing.
     */
    private static function refuseSameSlot(
        TimetableEntry $a,
        TimetableEntry $b
    ): void {
        if (
            $a->day_of_week === $b->day_of_week
            && Fmt::time($a->start_time) === Fmt::time($b->start_time)
            && Fmt::time($a->end_time) === Fmt::time($b->end_time)
        ) {
            abort(
                400,
                'Both classes are already on the same day and time; swapping them changes nothing'
            );
        }
    }

    private static function notify(
        TimetableEntry $a,
        TimetableEntry $b,
        string $type,
        int $swapId,
        string $message
    ): void {
        Notifier::notifyMany(
            Notifier::recipientsForSwap($a, $b),
            $type,
            $message,
            $swapId
        );
    }
}
