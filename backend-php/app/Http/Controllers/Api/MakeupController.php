<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Http\Requests\BookMakeupRequest;
use App\Http\Requests\FindMakeupSlotsRequest;
use App\Http\Resources\MakeupClassResource;
use App\Models\Course;
use App\Models\MakeupClass;
use App\Models\Room;
use App\Models\Section;
use App\Models\Teacher;
use App\Models\User;
use App\Services\MakeupSolver;
use App\Services\Notifier;
use App\Services\SchedulerRules;
use App\Support\DayTime;
use App\Support\Fmt;
use App\Support\OwnSection;
use App\Support\Roles;
use Carbon\CarbonImmutable;
use Illuminate\Database\UniqueConstraintViolationException;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Http\Resources\Json\AnonymousResourceCollection;
use Illuminate\Support\Facades\DB;
use InvalidArgumentException;

/**
 * Makeup classes (backend/app/routers/makeup.py): find free slots, book one, list them.
 * Staff may search and book: a teacher (or HOD) for themselves, a coordinator for
 * their department's teachers, an admin for anyone.
 *
 * Requests (web_hod.docx R37, R38; answers of 18 Dec Q6, Q11): what someone books
 * for THEMSELVES (teacher, HOD, coordinator) is a "requested" makeup. It is
 * checked for clashes but holds no room and is on no timetable until the
 * coordinator of the teacher's department approves it (the HOD for the
 * coordinator's own; an admin any), which checks again and books it. A
 * coordinator booking for another teacher of their department, and an admin,
 * book directly ("scheduled"), as before.
 */
class MakeupController extends Controller
{
    public function findSlots(FindMakeupSlotsRequest $request, MakeupSolver $solver): JsonResponse
    {
        $q = $request->validated();
        $days = ($q['days'] ?? null) ?: MakeupSolver::WEEKDAYS;
        foreach ($days as $day) {
            self::refuseBadDay($day);
        }
        $teacher = Teacher::find($q['teacher_id']);
        if ($teacher !== null) {   // a missing teacher is reported by the solver (422)
            self::checkBooksFor($request->user(), $teacher);
        }

        try {
            $slots = $solver->find((int) $q['section_id'], (int) $q['teacher_id'], (int) $q['course_id'],
                (int) ($q['duration_minutes'] ?? 60), isset($q['preferred_room_id']) ? (int) $q['preferred_room_id'] : null,
                $days, $q['term'] ?? 'Fall 2026');
        } catch (InvalidArgumentException $e) {
            abort(422, $e->getMessage());
        }

        return response()->json($slots);
    }

    public function store(BookMakeupRequest $request, MakeupSolver $solver): JsonResponse
    {
        $b = $request->validated();
        $start = Fmt::time($b['start_time']);
        $end = Fmt::time($b['end_time']);
        if ($end <= $start) {
            abort(422, 'end_time must be after start_time');
        }
        self::refuseBadDay($b['day_of_week']);
        // The timetable grid places a makeup by day_of_week, a week view by class_date:
        // when both are given they must agree, or it lands in the wrong column
        // (review of #134).
        if (! empty($b['class_date'])) {
            $weekday = CarbonImmutable::createFromFormat('!Y-m-d', $b['class_date'], DayTime::LOCAL_TIMEZONE)->format('l');
            if ($weekday !== $b['day_of_week']) {
                abort(422, "class_date {$b['class_date']} is a $weekday, not a {$b['day_of_week']}");
            }
        }

        $section = Section::find($b['section_id']);
        $teacher = Teacher::find($b['teacher_id']);
        $course = Course::find($b['course_id']);
        $room = Room::find($b['room_id']);
        if (! $section || ! $teacher || ! $course || ! $room) {
            abort(404, 'Section, teacher, course, or room not found');
        }
        $me = $request->user();
        self::checkBooksFor($me, $teacher);
        self::checkRoom($section, $course, $room);
        $direct = self::booksDirectly($me, $teacher);

        try {
            $makeup = DB::transaction(function () use ($b, $start, $end, $course, $room, $solver, $me, $direct) {
                self::lockAndCheckClashes($solver, $b['term'] ?? 'Fall 2026', ['day' => $b['day_of_week'], 'start' => $start, 'end' => $end,
                    'section_id' => (int) $b['section_id'], 'course_id' => (int) $b['course_id'],
                    'teacher_id' => (int) $b['teacher_id'], 'room_id' => (int) $b['room_id']]);

                $makeup = MakeupClass::create([
                    'course_id' => $b['course_id'], 'section_id' => $b['section_id'], 'teacher_id' => $b['teacher_id'],
                    'room_id' => $b['room_id'], 'class_date' => $b['class_date'] ?? null, 'day_of_week' => $b['day_of_week'],
                    'start_time' => $start, 'end_time' => $end, 'reason' => $b['reason'] ?? null,
                    'status' => $direct ? 'scheduled' : 'requested', 'created_by' => $me->id,
                ]);
                // A request tells nobody yet (R44: not the HOD either); a booking tells the
                // teacher and the students, in the same transaction.
                if ($direct) {
                    self::notifyBooked($makeup, $course, $room);
                }

                return $makeup;
            });
        } catch (UniqueConstraintViolationException) {
            // uq_makeup_room_slot: someone booked this room at this time a moment ago.
            abort(409, 'This room was just booked for that time. Search again for a free slot.');
        }

        return (new MakeupClassResource($makeup->fresh()))->response()->setStatusCode(201);
    }

    /** ?scope=mine (the makeups of my classes, any status) | to_decide (requests I may decide). */
    public function requests(Request $request): AnonymousResourceCollection
    {
        $scope = $request->validate(['scope' => ['nullable', 'in:mine,to_decide']])['scope'] ?? 'mine';
        $me = $request->user();
        $query = MakeupClass::query()->with('teacher')->orderByDesc('created_at')->orderByDesc('id');

        $rows = match ($scope) {
            'mine' => $me->teacher ? $query->where('teacher_id', $me->teacher->id)->get() : collect(),
            'to_decide' => Roles::of($me) === Roles::TEACHER ? collect() : $query->where('status', 'requested')
                ->when(Roles::of($me) !== Roles::ADMIN, fn ($q) => $q->whereHas('teacher', fn ($t) => $t->where('department_id', $me->department_id)))
                ->get()->filter(fn (MakeupClass $m) => self::canDecide($me, $m))->values(),
        };

        return MakeupClassResource::collection($rows);
    }

    /** The coordinator (the HOD for the coordinator's own, an admin any): checks again and books it. */
    public function approve(Request $request, MakeupSolver $solver, int $makeupId): MakeupClassResource
    {
        $me = $request->user();
        try {
            $makeup = DB::transaction(function () use ($me, $solver, $makeupId) {
                $makeup = self::lockRequest($makeupId, $me);
                [$section, $course, $room] = [$makeup->section, $makeup->course, $makeup->room];
                self::checkRoom($section, $course, $room);
                self::lockAndCheckClashes($solver, 'Fall 2026', ['day' => $makeup->day_of_week,
                    'start' => Fmt::time($makeup->start_time), 'end' => Fmt::time($makeup->end_time),
                    'section_id' => $makeup->section_id, 'course_id' => $makeup->course_id,
                    'teacher_id' => $makeup->teacher_id, 'room_id' => $makeup->room_id]);
                $makeup->update(['status' => 'scheduled', 'decided_by' => $me->id, 'decided_at' => now('UTC')]);
                self::notifyBooked($makeup, $course, $room);

                return $makeup;
            });
        } catch (UniqueConstraintViolationException) {
            abort(409, 'This room was just booked for that time. Search again for a free slot.');
        }

        return new MakeupClassResource($makeup->fresh());
    }

    /** Needs a note: the teacher reads it. */
    public function reject(Request $request, int $makeupId): MakeupClassResource
    {
        $note = trim($request->validate(['note' => ['required', 'string', 'max:5000']])['note']);
        if ($note === '') {
            abort(422, 'Write a note explaining the rejection');
        }
        $me = $request->user();
        $makeup = DB::transaction(function () use ($me, $makeupId, $note) {
            $makeup = self::lockRequest($makeupId, $me);
            $makeup->update(['status' => 'rejected', 'decided_by' => $me->id, 'decided_at' => now('UTC'), 'decision_note' => $note]);
            Notifier::notifyMany(Notifier::teacherUserIds([$makeup->teacher_id]), 'makeup_rejected',
                "Your makeup request for {$makeup->course->code} on ".self::when($makeup)." was rejected: $note", $makeup->id);

            return $makeup;
        });

        return new MakeupClassResource($makeup->fresh());
    }

    /** The teacher withdraws their own request while it waits. */
    public function cancel(Request $request, int $makeupId): MakeupClassResource
    {
        $me = $request->user();
        $makeup = DB::transaction(function () use ($me, $makeupId) {
            $makeup = MakeupClass::whereKey($makeupId)->lockForUpdate()->first() ?? abort(404, 'Makeup request not found');
            if ($makeup->teacher?->user_id !== $me->id) {
                abort(403, 'Only the teacher can cancel this makeup request');
            }
            self::mustBeRequested($makeup);
            $makeup->update(['status' => 'cancelled']);

            return $makeup;
        });

        return new MakeupClassResource($makeup->fresh());
    }

    /** Scheduled makeups by day and time. Filters: section_id, teacher_id. */
    public function index(Request $request): AnonymousResourceCollection
    {
        $q = $request->validate(['section_id' => ['nullable', 'integer'], 'teacher_id' => ['nullable', 'integer']]);

        $query = MakeupClass::where('status', 'scheduled');
        OwnSection::limit($query, $request->user(), $q['section_id'] ?? null);
        $makeups = $query
            ->when($q['section_id'] ?? null, fn ($w, $id) => $w->where('section_id', $id))
            ->when($q['teacher_id'] ?? null, fn ($w, $id) => $w->where('teacher_id', $id))
            ->orderBy('day_of_week')->orderBy('start_time')->get();

        return MakeupClassResource::collection($makeups);
    }

    /**
     * Booked at once rather than requested: an admin's booking, or a coordinator's
     * for another teacher of their department. Everyone's own makeup is a request
     * (Q11; the coordinator's own too, Q6).
     */
    private static function booksDirectly(User $user, Teacher $teacher): bool
    {
        return Roles::of($user) === Roles::ADMIN
            || (Roles::of($user) === Roles::COORDINATOR && $teacher->user_id !== $user->id
                && Roles::managesDepartment($user, $teacher->department_id));
    }

    /**
     * Never the teacher themselves. An admin any; otherwise the teacher's
     * department decides: its coordinator, or its HOD when the teacher is the
     * coordinator (Q6).
     */
    private static function canDecide(User $user, MakeupClass $makeup): bool
    {
        $teacher = $makeup->teacher;
        if ($teacher === null || $teacher->user_id === $user->id) {
            return false;
        }
        if (Roles::of($user) === Roles::ADMIN) {
            return true;
        }
        if ($teacher->department_id === null || $user->department_id !== $teacher->department_id) {
            return false;
        }
        $teacherUser = $teacher->user_id !== null ? User::find($teacher->user_id) : null;
        $byCoordinator = $teacherUser !== null && Roles::of($teacherUser) === Roles::COORDINATOR;

        return match (Roles::of($user)) {
            Roles::COORDINATOR => ! $byCoordinator,
            Roles::HOD => $byCoordinator,
            default => false,
        };
    }

    /** The request, locked, still waiting, and the user's to decide. */
    private static function lockRequest(int $makeupId, User $user): MakeupClass
    {
        $makeup = MakeupClass::whereKey($makeupId)->lockForUpdate()->first() ?? abort(404, 'Makeup request not found');
        self::mustBeRequested($makeup);
        if (! self::canDecide($user, $makeup)) {
            abort(403, 'You may not decide this makeup request');
        }

        return $makeup;
    }

    private static function mustBeRequested(MakeupClass $makeup): void
    {
        if ($makeup->status !== 'requested') {
            abort(409, "Makeup request is already {$makeup->status}");
        }
    }

    private static function checkRoom(Section $section, Course $course, Room $room): void
    {
        if (! $room->isUsableBy($section->department_id)) {
            abort(409, "That room belongs to another department; use one of the section's department's rooms or a shared one");
        }
        if ($unsuitable = SchedulerRules::roomSuitability($section->student_count, $room->capacity, $course->is_lab, $room->room_type)) {
            abort(409, $unsuitable[0]['message']);
        }
    }

    /**
     * Lock room, teacher and section (always in that order: no deadlocks), so two
     * bookings for any of them run one after the other and the second sees the
     * first; then refuse a hard clash with the timetable or a scheduled makeup.
     */
    private static function lockAndCheckClashes(MakeupSolver $solver, string $term, array $candidate): void
    {
        foreach ([Room::class => $candidate['room_id'], Teacher::class => $candidate['teacher_id'], Section::class => $candidate['section_id']] as $model => $id) {
            $model::whereKey($id)->lockForUpdate()->first();
        }
        if ($clashes = SchedulerRules::hardClashes($candidate, $solver->activeSlots($term))) {
            abort(409, $clashes[0]['message']);
        }
    }

    /** "01 Dec 2026, Tuesday 11:00-12:00", or without the date. */
    private static function when(MakeupClass $m): string
    {
        $when = "{$m->day_of_week} ".substr((string) Fmt::time($m->start_time), 0, 5).'-'.substr((string) Fmt::time($m->end_time), 0, 5);

        return $m->class_date ? CarbonImmutable::parse($m->class_date)->format('d M Y').", $when" : $when;
    }

    /**
     * The teacher and the section's students: a booking, or an approved request.
     * The HOD of the section's department too (R42), unless they are the teacher.
     */
    private static function notifyBooked(MakeupClass $makeup, Course $course, Room $room): void
    {
        Notifier::notifyMany(Notifier::recipientsForMakeup($makeup->teacher_id, $makeup->section_id),
            'makeup_added', "Makeup class added: {$course->code} on ".self::when($makeup)." in {$room->name}.", $makeup->id);
        $teacher = Teacher::find($makeup->teacher_id);
        $section = Section::find($makeup->section_id);
        Notifier::notifyMany(Notifier::hodUserIds([$section?->department_id], Notifier::teacherUserIds([$makeup->teacher_id])),
            'makeup_added', ($teacher?->name ?? 'A teacher')." has a makeup class: {$course->code} for {$section?->name} on ".self::when($makeup).'.', $makeup->id);
    }

    /**
     * 403 unless the user may act for this teacher: themselves, their department's
     * coordinator, or an admin. Not the HOD for others (R39, web_hod.docx).
     */
    private static function checkBooksFor(User $user, Teacher $teacher): void
    {
        if ($teacher->user_id === $user->id || Roles::managesDepartment($user, $teacher->department_id)) {
            return;
        }
        abort(403, 'You can only book makeup classes for yourself');
    }

    private static function refuseBadDay(string $day): void
    {
        if (! in_array($day, DayTime::DAYS, true)) {   // full names only, like Python's VALID_DAYS
            abort(422, 'Invalid day_of_week: '.DayTime::repr($day));
        }
        // The finder only ever offered Monday to Friday; booking now keeps to the
        // same days, so a weekend makeup can't be saved by hand either.
        if (! in_array($day, MakeupSolver::WEEKDAYS, true)) {
            abort(422, "Makeup classes are held Monday to Friday, not on $day");
        }
    }
}
