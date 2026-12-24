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
     * Check whether a teacher owns the scheduled class.
     */
    public static function canRequest(User $user, TimetableEntry $entry): bool
    {
        return $user->role === Roles::TEACHER
            && $user->teacher !== null
            && (int) $entry->teacher_id === (int) $user->teacher->id;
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
     * List requests visible to the logged-in user.
     */
    public static function listFor(User $user): Collection
    {
        $query = TeacherExemptionRequest::query()
            ->with(['teacher', 'timetableEntry.section', 'decisionMaker'])
            ->orderByDesc('created_at')
            ->orderByDesc('id');

        return match ($user->role) {
            Roles::TEACHER => $user->teacher
                ? $query->where('teacher_id', $user->teacher->id)->get()
                : collect(),

            Roles::HOD, Roles::COORDINATOR => $query
                ->whereHas('timetableEntry.section', fn ($q) =>
                    $q->where('department_id', $user->department_id)
                )->get(),

            Roles::ADMIN => $query->get(),

            default => abort(403, 'Not allowed to list exemption requests.'),
        };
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

            if (! Roles::managesDepartment(
                $user,
                $entry->section->department_id
            )) {
                abort(403, 'You cannot decide requests from another department.');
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
