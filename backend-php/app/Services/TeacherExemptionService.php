<?php

namespace App\Services;

use App\Models\Room;
use App\Models\Section;
use App\Models\Teacher;
use App\Models\TeacherExemptionRequest;
use App\Models\TimetableDraft;
use App\Models\TimetableEntry;
use App\Models\User;
use App\Support\Fmt;
use App\Support\Roles;
use Illuminate\Database\UniqueConstraintViolationException;
use Illuminate\Support\Collection;
use Illuminate\Support\Facades\DB;

/**
 * Class change requests: "this weekly slot doesn't suit me, this one does".
 *
 *   1. A teacher picks one of their own classes, any day and time inside the
 *      university's hours, and gives a reason. They are NOT told about clashes:
 *      sorting those out is the coordinator's job (decided 24 Dec).
 *   2. The section's department's coordinator (or an admin) decides:
 *        accept  the class moves for good, live at once, like an approved swap.
 *                Refused while the teacher or the section is busy then. If only
 *                the room is taken, the coordinator picks a free one.
 *        reject  nothing moves; the note is required, so the teacher knows
 *                what to ask for next.
 *
 * Accepting runs in one transaction that locks what it reads and checks the
 * clashes again: the page's answer may be minutes old.
 */
final class TeacherExemptionService
{
    /** Check whether a teacher owns the scheduled class. */
    public static function canRequest(User $user, TimetableEntry $entry): bool
    {
        return $user->role === Roles::TEACHER
            && $user->teacher !== null
            && (int) $entry->teacher_id === (int) $user->teacher->id;
    }

    public static function create(User $user, int $entryId, string $day, string $start, string $end, string $reason): TeacherExemptionRequest
    {
        return DB::transaction(function () use ($user, $entryId, $day, $start, $end, $reason) {
            // Locking the class stops two requests at once from both passing the "already waiting" check.
            $entry = TimetableEntry::whereKey($entryId)->lockForUpdate()->firstOrFail();
            if (! self::canRequest($user, $entry)) {
                abort(403, 'You can only ask to change your own classes.');
            }

            // The same rules as a class changed by hand: a weekday, inside 08:00-19:10, end after start (422).
            $wanted = ClassChange::normalize([...$entry->only(ClassChange::FIELDS),
                'day_of_week' => $day, 'start_time' => $start, 'end_time' => $end]);
            [$fromStart, $fromEnd] = [Fmt::time($entry->start_time), Fmt::time($entry->end_time)];
            if ([$wanted['day_of_week'], $wanted['start_time'], $wanted['end_time']] === [$entry->day_of_week, $fromStart, $fromEnd]) {
                abort(422, 'This class is already at that day and time.');
            }

            // suggested_day: a request left over from the old one-date form doesn't block a new one.
            $waiting = TeacherExemptionRequest::where('timetable_entry_id', $entry->id)
                ->where('status', 'pending')->whereNotNull('suggested_day')->exists();
            if ($waiting) {
                abort(409, 'You already have a request waiting for this class.');
            }

            return TeacherExemptionRequest::create([
                'teacher_id' => $user->teacher->id,
                'timetable_entry_id' => $entry->id,
                'suggested_day' => $wanted['day_of_week'],
                'suggested_start' => $wanted['start_time'],
                'suggested_end' => $wanted['end_time'],
                'from_day' => $entry->day_of_week,
                'from_start' => $fromStart,
                'from_end' => $fromEnd,
                'reason' => trim($reason),
                'status' => 'pending',
            ]);
        });
    }

    /** List requests visible to the logged-in user. */
    public static function listFor(User $user): Collection
    {
        $query = TeacherExemptionRequest::query()
            ->with(['teacher', 'timetableEntry.section', 'timetableEntry.course', 'timetableEntry.room', 'decisionMaker'])
            ->orderByDesc('created_at')
            ->orderByDesc('id');

        $requests = match ($user->role) {
            Roles::TEACHER => $user->teacher
                ? $query->where('teacher_id', $user->teacher->id)->get()
                : collect(),

            Roles::HOD, Roles::COORDINATOR => $query
                ->whereHas('timetableEntry.section', fn ($q) => $q->where('department_id', $user->department_id))
                ->get(),

            Roles::ADMIN => $query->get(),

            default => abort(403, 'Not allowed to list class change requests.'),
        };

        self::addReviews($user, $requests);

        return $requests;
    }

    /** The class moves to the asked day and time, in its own room or in $roomId. */
    public static function approve(int $requestId, User $approver, ?string $note, ?int $roomId = null): TeacherExemptionRequest
    {
        try {
            return DB::transaction(function () use ($requestId, $approver, $note, $roomId) {
                [$request, $entry] = self::lockPending($requestId, $approver);
                if ($request->suggested_day === null) {
                    abort(409, 'This is an old request for one date, with no new time to move the class to. Reject it and ask the teacher to send a new one.');
                }
                if ((int) $entry->teacher_id !== (int) $request->teacher_id) {
                    abort(409, 'This class has another teacher now. Reject this request.');
                }

                // Room, teacher, section: the order MakeupController locks them in, so a makeup booked at
                // the same moment waits for this one (or this for it) and the later of the two sees the clash.
                Room::whereIn('id', array_filter([$entry->room_id, $roomId]))->orderBy('id')->lockForUpdate()->get();
                Teacher::whereKey($entry->teacher_id)->lockForUpdate()->first();
                Section::whereKey($entry->section_id)->lockForUpdate()->first();

                $review = self::review($request, app(MakeupSolver::class)->activeSlots($entry->term));
                if ($review['clash'] !== null) {
                    abort(409, $review['clash']);
                }
                if ($roomId !== null && $roomId !== $entry->room_id) {
                    // Only a room the page could have offered: this department's or shared, right type, big enough, free.
                    in_array($roomId, array_column($review['free_rooms'], 'id'), true)
                        || abort(409, 'That room is not free or does not fit this class. Choose another one.');
                } elseif ($review['room_clash'] !== null) {
                    abort(409, $review['room_clash'].' Choose a free room.');
                }

                $was = ClassChange::describe($entry);
                // The class may have moved since the request was sent: record where it really came from.
                $from = ['from_day' => $entry->day_of_week, 'from_start' => Fmt::time($entry->start_time), 'from_end' => Fmt::time($entry->end_time)];
                $entry->update([
                    'day_of_week' => $request->suggested_day,
                    'start_time' => Fmt::time($request->suggested_start),
                    'end_time' => Fmt::time($request->suggested_end),
                    'room_id' => $roomId ?? $entry->room_id,
                ]);
                $request->update([...$from, 'status' => 'approved', 'decision_by' => $approver->id,
                    'decision_note' => $note, 'decided_at' => now('UTC')]);

                // The teacher and the section's students, then the HOD, as for any class that moves.
                $now = ClassChange::describe($entry);
                Notifier::notifyMany(Notifier::recipientsForEntries([$entry->teacher_id], [$entry->section_id]),
                    'schedule_changed', "Timetable changed: $now (was $was).", $entry->id);
                Notifier::notifyMany(Notifier::hodUserIds([$entry->section->department_id], Notifier::teacherUserIds([$entry->teacher_id])),
                    'schedule_changed', "{$request->teacher->name}'s class moved at their request: $now (was $was).", $entry->id);

                return self::fresh($request);
            });
        } catch (UniqueConstraintViolationException) {
            abort(409, 'This section already has this course at that time.');
        }
    }

    public static function reject(int $requestId, User $decider, string $note): TeacherExemptionRequest
    {
        return DB::transaction(function () use ($requestId, $decider, $note) {
            [$request, $entry] = self::lockPending($requestId, $decider);
            $request->update(['status' => 'rejected', 'decision_by' => $decider->id, 'decision_note' => $note, 'decided_at' => now('UTC')]);
            // The teacher only: nothing moved, so the students and the HOD have nothing to hear.
            Notifier::notifyMany(Notifier::teacherUserIds([$request->teacher_id]), 'class_change_rejected',
                'Your request to move '.ClassChange::describe($entry)." was rejected: $note", $request->id);

            return self::fresh($request);
        });
    }

    // ------------------------------------------------------------------ helpers

    /**
     * What stands in the way of accepting this request now:
     *   clash       the teacher or the section is busy then: can't be accepted
     *   room_clash  only the class's room is taken: another room solves it
     *   free_rooms  the rooms to choose from, only when room_clash
     *
     * @param  list<array>  $slots  MakeupSolver::activeSlots(): every class and scheduled makeup
     */
    private static function review(TeacherExemptionRequest $request, array $slots): array
    {
        $entry = $request->timetableEntry;
        $wanted = ['day' => $request->suggested_day, 'start' => Fmt::time($request->suggested_start), 'end' => Fmt::time($request->suggested_end)]
            + ClassChange::slot($entry, $entry->id);

        // Without a room the check sees only the teacher and the section.
        $clash = ClassChange::firstClash(['room_id' => null] + $wanted, $slots);
        $roomClash = $clash === null ? ClassChange::firstClash($wanted, $slots) : null;

        return [
            'clash' => $clash,
            'room_clash' => $roomClash,
            'free_rooms' => $roomClash === null ? [] : self::freeRooms($entry, $wanted, $slots),
        ];
    }

    /** @return list<array{id: int, name: string, capacity: ?int}> */
    private static function freeRooms(TimetableEntry $entry, array $wanted, array $slots): array
    {
        return Room::usableBy($entry->section->department_id)->orderBy('name')->get()
            ->filter(function (Room $room) use ($entry, $wanted, $slots) {
                // A room of the wrong type or too small is out. Unknown sizes are not: a section made by an
                // upload has no student count, and hiding every room would leave the coordinator stuck.
                $problems = array_diff(array_column(SchedulerRules::roomSuitability($entry->section->student_count,
                    $room->capacity, (bool) $entry->course->is_lab, $room->room_type), 'kind'), ['unknown_capacity']);

                return $problems === [] && SchedulerRules::hardClashes(['room_id' => $room->id] + $wanted, $slots) === [];
            })
            ->map(fn (Room $room) => ['id' => $room->id, 'name' => $room->name, 'capacity' => $room->capacity])
            ->values()->all();
    }

    /** Adds review() to the pending requests this user may decide; nobody else gets one. */
    private static function addReviews(User $user, Collection $requests): void
    {
        $slots = [];    // term => activeSlots(), read once and not once per request
        $drafts = [];   // department id => its open draft's id, or null
        foreach ($requests as $request) {
            $entry = $request->timetableEntry;
            $department = $entry?->section?->department_id;
            if ($request->status !== 'pending' || $request->suggested_day === null || ! $entry
                || ! Roles::managesDepartment($user, $department)) {
                continue;
            }
            $slots[$entry->term] ??= app(MakeupSolver::class)->activeSlots($entry->term);
            if (! array_key_exists($department, $drafts)) {
                $drafts[$department] = TimetableDraft::where('department_id', $department)
                    ->whereIn('status', TimetableDraft::OPEN)->value('id');
            }
            // A move makes an open draft out of date (TimetableDrafts::STALE): the page warns first.
            $request->review = self::review($request, $slots[$entry->term]) + ['open_draft_id' => $drafts[$department]];
        }
    }

    /**
     * The request and its class, locked, still waiting, and this user's to decide.
     *
     * @return array{0: TeacherExemptionRequest, 1: TimetableEntry}
     */
    private static function lockPending(int $requestId, User $user): array
    {
        $request = TeacherExemptionRequest::lockForUpdate()->findOrFail($requestId);
        if ($request->status !== 'pending') {
            abort(409, 'This request has already been decided.');
        }
        $entry = TimetableEntry::whereKey($request->timetable_entry_id)->lockForUpdate()->first();
        if (! $entry || ! $entry->section) {
            abort(422, 'The scheduled class is no longer available.');
        }
        if (! Roles::managesDepartment($user, $entry->section->department_id)) {
            abort(403, 'You cannot decide requests from another department.');
        }
        $request->setRelation('timetableEntry', $entry);

        return [$request, $entry];
    }

    private static function fresh(TeacherExemptionRequest $request): TeacherExemptionRequest
    {
        return $request->load(['teacher', 'timetableEntry.section', 'timetableEntry.course', 'timetableEntry.room', 'decisionMaker']);
    }
}
