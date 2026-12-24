<?php
namespace App\Services;

use App\Models\TeacherExemptionRequest;
use App\Models\TimetableEntry;
use App\Models\User;
use App\Support\Roles;
use Carbon\Carbon;
use Illuminate\Support\Collection;
use Illuminate\Support\Facades\DB;

final class TeacherExemptionService
{
    /**
     * Check whether a teacher (or a coordinator, who teaches too) owns the scheduled class.
     */
    public static function canRequest(User $user, TimetableEntry $entry): bool
    {
        return in_array(Roles::of($user), [Roles::TEACHER, Roles::COORDINATOR], true)
            && $user->teacher !== null
            && (int) $entry->teacher_id === (int) $user->teacher->id;
    }

    /**
     * Who decides, as for swaps and makeups: the coordinator of the class's
     * department decides a teacher's request, its HOD only the coordinator's
     * own, an admin any. Nobody decides their own.
     */
    public static function canDecide(User $user, TeacherExemptionRequest $request): bool
    {
        $requester = $request->teacher?->user;
        if ($requester !== null && $requester->id === $user->id) {
            return false;
        }
        if (Roles::of($user) === Roles::ADMIN) {
            return true;
        }
        $department = $request->timetableEntry?->section?->department_id;
        if (! Roles::isOwnDepartment($user, $department)) {
            return false;
        }
        $byCoordinator = $requester !== null
            && Roles::of($requester) === Roles::COORDINATOR
            && Roles::isOwnDepartment($requester, $department);

        return match (Roles::of($user)) {
            Roles::COORDINATOR => ! $byCoordinator,
            Roles::HOD => $byCoordinator,
            default => false,
        };
    }

    /**
     * Create a one-time exemption request.
     */
    public static function create(
        User $user,
        int $entryId,
        string $classDate,
        string $reason
    ): TeacherExemptionRequest {
        return DB::transaction(function () use (
            $user,
            $entryId,
            $classDate,
            $reason
        ) {
            $entry = TimetableEntry::whereKey($entryId)
                ->lockForUpdate()
                ->firstOrFail();

            if (! self::canRequest($user, $entry)) {
                abort(403, 'You can only request exemption for your own classes.');
            }

            $requestedDay = Carbon::createFromFormat('Y-m-d', $classDate)
                ->format('l');

            if ($requestedDay !== $entry->day_of_week) {
                abort(422, 'Selected date does not match the scheduled class day.');
            }

            $alreadyPending = TeacherExemptionRequest::where(
                'teacher_id',
                $user->teacher->id
            )
                ->where('timetable_entry_id', $entry->id)
                ->whereDate('class_date', $classDate)
                ->where('status', 'pending')
                ->exists();

            if ($alreadyPending) {
                abort(409, 'A pending request already exists for this class and date.');
            }

            return TeacherExemptionRequest::create([
                'teacher_id' => $user->teacher->id,
                'timetable_entry_id' => $entry->id,
                'class_date' => $classDate,
                'reason' => trim($reason),
                'status' => 'pending',
            ]);
        });
    }

    /**
     * scope "mine": the requests they made. "to_decide": the requests that are
     * theirs to decide (canDecide), decided ones included.
     * No scope: "mine" for a teacher, "to_decide" for the others.
     */
    public static function listFor(User $user, ?string $scope = null): Collection
    {
        $role = Roles::of($user);
        $scope ??= $role === Roles::TEACHER ? 'mine' : 'to_decide';

        $query = TeacherExemptionRequest::query()
            ->with(['teacher.user', 'timetableEntry.section', 'decisionMaker'])
            ->orderByDesc('created_at')
            ->orderByDesc('id');

        if ($scope === 'mine') {
            return $user->teacher
                ? $query->where('teacher_id', $user->teacher->id)->get()
                : collect();
        }

        return $query
            ->when($role !== Roles::ADMIN, fn ($q) => $q->whereHas(
                'timetableEntry.section',
                fn ($s) => $s->where('department_id', $user->department_id)
            ))
            ->get()
            ->filter(fn (TeacherExemptionRequest $r) => self::canDecide($user, $r))
            ->values();
    }

    /**
     * Approve a pending request.
     */
    public static function approve(
        int $requestId,
        User $approver,
        ?string $note
    ): TeacherExemptionRequest {
        return self::decide($requestId, $approver, 'approved', $note);
    }

    /**
     * Reject a pending request.
     */
    public static function reject(
        int $requestId,
        User $decider,
        ?string $note
    ): TeacherExemptionRequest {
        return self::decide($requestId, $decider, 'rejected', $note);
    }

    /**
     * Process approval or rejection safely.
     */
    private static function decide(
        int $requestId,
        User $user,
        string $status,
        ?string $note
    ): TeacherExemptionRequest {
        return DB::transaction(function () use (
            $requestId,
            $user,
            $status,
            $note
        ) {
            $exemptionRequest = TeacherExemptionRequest::with(
                'timetableEntry.section'
            )
                ->lockForUpdate()
                ->findOrFail($requestId);

            if ($exemptionRequest->status !== 'pending') {
                abort(409, 'This request has already been decided.');
            }

            $entry = $exemptionRequest->timetableEntry;

            if (! $entry || ! $entry->section) {
                abort(422, 'The scheduled class is no longer available.');
            }

            if (! self::canDecide($user, $exemptionRequest)) {
                abort(403, 'You may not decide this exemption request.');
            }

            $exemptionRequest->update([
                'status' => $status,
                'decision_by' => $user->id,
                'decision_note' => $note,
                'decided_at' => now('UTC'),
            ]);

            return $exemptionRequest->load([
                'teacher',
                'timetableEntry',
                'decisionMaker',
            ]);
        });
    }
}
