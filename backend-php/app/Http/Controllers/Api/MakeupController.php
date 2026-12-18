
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
 * Makeup classes: find free slots, book one, and list scheduled classes.
 *
 * Teachers may book for themselves, coordinators for their department,
 * and admins for any department.
 */
class MakeupController extends Controller
{
    public function findSlots(
        FindMakeupSlotsRequest $request,
        MakeupSolver $solver
    ): JsonResponse {
        $q = $request->validated();

        $days = ($q['days'] ?? null) ?: MakeupSolver::WEEKDAYS;

        foreach ($days as $day) {
            self::refuseBadDay($day);
        }

        $teacher = Teacher::find($q['teacher_id']);

        if ($teacher !== null) {
            // A missing teacher is reported by the solver (422).
            self::checkBooksFor($request->user(), $teacher);
        }

        try {
            $slots = $solver->find(
                (int) $q['section_id'],
                (int) $q['teacher_id'],
                (int) $q['course_id'],
                (int) ($q['duration_minutes'] ?? 60),
                isset($q['preferred_room_id'])
                    ? (int) $q['preferred_room_id']
                    : null,
                $days,
                $q['term'] ?? 'Fall 2026'
            );
        } catch (InvalidArgumentException $e) {
            abort(422, $e->getMessage());
        }

        return response()->json($slots);
    }

    public function store(
        BookMakeupRequest $request,
        MakeupSolver $solver
    ): JsonResponse {
        $b = $request->validated();

        $start = Fmt::time($b['start_time']);
        $end = Fmt::time($b['end_time']);

        if ($end <= $start) {
            abort(422, 'end_time must be after start_time');
        }

        self::refuseBadDay($b['day_of_week']);

        // When class_date is provided, it must match day_of_week.
        if (!empty($b['class_date'])) {
            $weekday = CarbonImmutable::createFromFormat(
                '!Y-m-d',
                $b['class_date'],
                DayTime::LOCAL_TIMEZONE
            )->format('l');

            if ($weekday !== $b['day_of_week']) {
                abort(
                    422,
                    "class_date {$b['class_date']} is a $weekday, not a {$b['day_of_week']}"
                );
            }
        }

        $section = Section::find($b['section_id']);
        $teacher = Teacher::find($b['teacher_id']);
        $course = Course::find($b['course_id']);
        $room = Room::find($b['room_id']);

        if (!$section || !$teacher || !$course || !$room) {
            abort(404, 'Section, teacher, course, or room not found');
        }

        // Check whether this user is allowed to book for this teacher.
        self::checkBooksFor($request->user(), $teacher);

        if (!$room->isUsableBy($section->department_id)) {
            abort(
                409,
                "That room belongs to another department; use one of the section's department's rooms or a shared one"
            );
        }

        if (
            $unsuitable = SchedulerRules::roomSuitability(
                $section->student_count,
                $room->capacity,
                $course->is_lab,
                $room->room_type
            )
        ) {
            abort(409, $unsuitable[0]['message']);
        }

        try {
            $makeup = DB::transaction(function () use (
                $b,
                $start,
                $end,
                $course,
                $room,
                $solver,
                $request
            ) {
                // Lock room, teacher and section to prevent simultaneous bookings.
                foreach (
                    [
                        Room::class => $b['room_id'],
                        Teacher::class => $b['teacher_id'],
                        Section::class => $b['section_id'],
                    ] as $model => $id
                ) {
                    $model::whereKey($id)->lockForUpdate()->first();
                }

                $candidate = [
                    'day' => $b['day_of_week'],
                    'start' => $start,
                    'end' => $end,
                    'section_id' => (int) $b['section_id'],
                    'course_id' => (int) $b['course_id'],
                    'teacher_id' => (int) $b['teacher_id'],
                    'room_id' => (int) $b['room_id'],
                ];

                if (
                    $clashes = SchedulerRules::hardClashes(
                        $candidate,
                        $solver->activeSlots($b['term'] ?? 'Fall 2026')
                    )
                ) {
                    abort(409, $clashes[0]['message']);
                }

                $makeup = MakeupClass::create([
                    'course_id' => $b['course_id'],
                    'section_id' => $b['section_id'],
                    'teacher_id' => $b['teacher_id'],
                    'room_id' => $b['room_id'],
                    'class_date' => $b['class_date'] ?? null,
                    'day_of_week' => $b['day_of_week'],
                    'start_time' => $start,
                    'end_time' => $end,
                    'reason' => $b['reason'] ?? null,
                    'status' => 'scheduled',
                    'created_by' => $request->user()->id,
                ]);

                // Notify the teacher and the section's students.
                $when = "{$b['day_of_week']} "
                    . substr($start, 0, 5)
                    . '-'
                    . substr($end, 0, 5);

                if (!empty($b['class_date'])) {
                    $when = CarbonImmutable::parse($b['class_date'])
                        ->format('d M Y') . ", $when";
                }

                Notifier::notifyMany(
                    Notifier::recipientsForMakeup(
                        (int) $b['teacher_id'],
                        (int) $b['section_id']
                    ),
                    'makeup_added',
                    "Makeup class added: {$course->code} on $when in {$room->name}.",
                    $makeup->id
                );

                return $makeup;
            });
        } catch (UniqueConstraintViolationException) {
            abort(
                409,
                'This room was just booked for that time. Search again for a free slot.'
            );
        }

        return (new MakeupClassResource($makeup->fresh()))
            ->response()
            ->setStatusCode(201);
    }

    /** Scheduled makeup classes by day and time. */
    public function index(Request $request): AnonymousResourceCollection
    {
        $q = $request->validate([
            'section_id' => ['nullable', 'integer'],
            'teacher_id' => ['nullable', 'integer'],
        ]);

        $query = MakeupClass::where('status', 'scheduled');

        OwnSection::limit(
            $query,
            $request->user(),
            $q['section_id'] ?? null
        );

        $makeups = $query
            ->when(
                $q['section_id'] ?? null,
                fn ($w, $id) => $w->where('section_id', $id)
            )
            ->when(
                $q['teacher_id'] ?? null,
                fn ($w, $id) => $w->where('teacher_id', $id)
            )
            ->orderBy('day_of_week')
            ->orderBy('start_time')
            ->get();

        return MakeupClassResource::collection($makeups);
    }

    /**
     * Allows:
     * - Teachers to book for themselves only.
     * - Coordinators to book for teachers in their own department.
     * - Admins to book for any department.
     *
     * HODs cannot book makeup classes.
     */
    private static function checkBooksFor(
        User $user,
        Teacher $teacher
    ): void {
        $role = Roles::of($user);

        if (
            $role === Roles::TEACHER
            && (int) $teacher->user_id === (int) $user->id
        ) {
            return;
        }

        if (
            Roles::canOperateDepartment(
                $user,
                $teacher->department_id
            )
        ) {
            return;
        }

        abort(
            403,
            'You can only book makeup classes for yourself or your department'
        );
    }

    private static function refuseBadDay(string $day): void
    {
        if (!in_array($day, DayTime::DAYS, true)) {
            abort(422, 'Invalid day_of_week: ' . DayTime::repr($day));
        }

        // Makeup classes are held Monday to Friday.
        if (!in_array($day, MakeupSolver::WEEKDAYS, true)) {
            abort(
                422,
                "Makeup classes are held Monday to Friday, not on $day"
            );
        }
    }
}
