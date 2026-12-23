<?php

namespace App\Http\Controllers\Api;

use App\Support\Limits;
use App\Http\Controllers\Controller;
use App\Http\Requests\StoreRoomRequest;
use App\Http\Requests\UpdateRoomRequest;
use App\Http\Resources\CourseResource;
use App\Http\Resources\DepartmentResource;
use App\Http\Resources\RoomResource;
use App\Models\Course;
use App\Models\Department;
use App\Models\Room;
use App\Models\Section;
use App\Models\Teacher;
use App\Models\User;
use App\Rules\NotBlankInteger;
use App\Support\DayTime;
use App\Support\Roles;
use Carbon\CarbonImmutable;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Database\UniqueConstraintViolationException;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Http\Resources\Json\AnonymousResourceCollection;

/**
 * Rooms and reference data (backend/app/routers/rooms.py). Every endpoint needs
 * a login. A room belongs to one department or is shared (department_id null):
 * the coordinator creates and changes their own department's rooms, an admin
 * every room, shared ones included. Not the HOD (web_hod.docx, 18 Dec).
 */
class RoomController extends Controller
{
    private const DUPLICATE_NAME = 'A room with this name already exists';

    private const OWN_DEPARTMENT = "You can only manage your own department's rooms. Shared rooms and other departments' rooms are changed by an admin: ask one.";

    /**
     * Rooms by name. Filters: min_capacity, building, search (part of the name),
     * department_id (that department's rooms and the shared ones).
     */
    public function index(Request $request): AnonymousResourceCollection
    {
        $q = $request->validate([
            'min_capacity' => ['nullable', 'integer', 'min:1'],
            'building' => ['nullable', 'string'],
            'search' => ['nullable', 'string'],
            'department_id' => ['nullable', 'integer'],
            'skip' => ['sometimes', 'integer', 'min:0'],
            'limit' => ['sometimes', 'integer', 'min:1', 'max:500'],
        ]);

        $rooms = Room::query()->orderBy('name')
            ->when($q['min_capacity'] ?? null, fn (Builder $b, $min) => $b->where('capacity', '>=', $min))
            ->when($q['building'] ?? null, fn (Builder $b, $building) => $b->where('building', $building))
            ->when($q['search'] ?? null, fn (Builder $b, $search) => $b->where('name', 'like', "%$search%"))
            ->when($q['department_id'] ?? null, fn (Builder $b, $id) => $b->usableBy((int) $id))
            ->skip((int) ($q['skip'] ?? 0))->take((int) ($q['limit'] ?? 100))
            ->get();

        return RoomResource::collection($rooms);
    }

    /**
     * Rooms with no class overlapping [start, end) on that day: no timetable entry and
     * no scheduled makeup class. Unknown capacity last. department_id: that
     * department's rooms and the shared ones.
     */
    public function empty(Request $request): AnonymousResourceCollection
    {
        $q = $request->validate([
            'day' => ['required_without:date', 'nullable', 'string'],
            'date' => ['nullable', 'date_format:Y-m-d'],
            'start' => ['required', 'string'],
            'end' => ['required', 'string'],
            'min_capacity' => ['nullable', 'integer', 'min:1'],
            'department_id' => ['nullable', 'integer'],
        ]);

        $day = isset($q['day']) ? DayTime::normalizeDay($q['day']) : null;
        $start = self::clockTime($q['start']);
        $end = self::clockTime($q['end']);
        if (isset($q['day']) && $day === null) {
            abort(422, 'Unrecognised day: '.DayTime::repr($q['day']));
        }
        // The date asked about (review of #146): a dated makeup takes its room on
        // that date only, an undated one every week. Without ?date=, the next such
        // weekday from today in Pakistan (today counts), so a makeup booked for a
        // later week doesn't hide a room that is free now.
        $date = self::dateFor($q['date'] ?? null, $day);
        $day = $date->format('l');
        if ($start === null || $end === null) {
            abort(422, 'start and end must look like HH:MM');
        }
        if ($end <= $start) {
            abort(422, 'end must be after start');
        }

        $rooms = Room::query()
            ->whereNotExists(fn ($busy) => $busy->from('timetable_entries')
                ->whereColumn('timetable_entries.room_id', 'rooms.id')
                ->where('timetable_entries.day_of_week', $day)
                ->where('timetable_entries.start_time', '<', $end)    // it starts before we end
                ->where('timetable_entries.end_time', '>', $start))   // and ends after we start
            // a makeup class booked there then takes it too, as in the makeup slot finder
            ->whereNotExists(fn ($busy) => $busy->from('makeup_classes')
                ->whereColumn('makeup_classes.room_id', 'rooms.id')
                ->where('makeup_classes.status', 'scheduled')
                ->where('makeup_classes.day_of_week', $day)
                ->where(fn ($on) => $on->whereNull('makeup_classes.class_date')
                    ->orWhereDate('makeup_classes.class_date', $date->toDateString()))
                ->where('makeup_classes.start_time', '<', $end)
                ->where('makeup_classes.end_time', '>', $start))
            ->when($q['min_capacity'] ?? null, fn (Builder $b, $min) => $b->where('capacity', '>=', $min))
            ->when($q['department_id'] ?? null, fn (Builder $b, $id) => $b->usableBy((int) $id))
            // SQL sorts NULL first; a room of unknown size shouldn't top the list.
            ->orderByRaw('capacity IS NULL')->orderBy('capacity')->orderBy('name')
            ->get();

        return RoomResource::collection($rooms);
    }

    public function show(int $roomId): RoomResource
    {
        return new RoomResource($this->find($roomId));
    }

    /** A coordinator's room is their department's unless they say otherwise (and they can't). */
    public function store(StoreRoomRequest $request): JsonResponse
    {
        $data = $request->validated();
        $user = $request->user();
        if (! array_key_exists('department_id', $data)) {
            $data['department_id'] = Roles::of($user) === Roles::ADMIN ? null : $user->department_id;
        }
        self::checkDepartment($user, $data['department_id']);
        if (Room::where('name', $data['name'])->exists()) {
            abort(409, self::DUPLICATE_NAME);
        }

        try {
            $room = Room::create($data);
        } catch (UniqueConstraintViolationException) {   // the same name sent twice at once
            abort(409, self::DUPLICATE_NAME);
        }

        return (new RoomResource($room))->response()->setStatusCode(201);
    }

    /** Changes only the fields sent. */
    public function update(UpdateRoomRequest $request, int $roomId): RoomResource
    {
        $room = $this->find($roomId);
        $data = $request->validated();
        $user = $request->user();
        // A coordinator may change a shared room's seats, type and building (Wajiha's
        // coordinator changes, point 7), but not who it belongs to: that is an admin's.
        // A HOD may not (the HOD writes no department data).
        $coordinatorOnShared = Roles::of($user) === Roles::COORDINATOR && $room->department_id === null;
        if (! Roles::managesDepartment($user, $room->department_id) && ! $coordinatorOnShared) {
            abort(403, self::OWN_DEPARTMENT);
        }
        if (array_key_exists('department_id', $data)) {
            if ($coordinatorOnShared) {
                abort(403, self::OWN_DEPARTMENT);
            }
            self::checkDepartment($user, $data['department_id']);
        }

        if (array_key_exists('name', $data) && $data['name'] !== $room->name
            && Room::where('name', $data['name'])->exists()) {
            abort(409, self::DUPLICATE_NAME);
        }

        try {
            $room->update($data);
        } catch (UniqueConstraintViolationException) {
            abort(409, self::DUPLICATE_NAME);
        }

        return new RoomResource($room->fresh());
    }

    public function departments(): AnonymousResourceCollection
    {
        return DepartmentResource::collection(Department::orderBy('name')->get());
    }

    /** Courses by code. Filters: department_id, search (code or title). */
    public function courses(Request $request): AnonymousResourceCollection
    {
        $q = $request->validate([
            'department_id' => ['nullable', 'integer'],
            'search' => ['nullable', 'string'],
            'skip' => ['sometimes', 'integer', 'min:0'],
            'limit' => ['sometimes', 'integer', 'min:1', 'max:500'],
        ]);

        $courses = Course::query()->orderBy('code')
            ->when($q['department_id'] ?? null, fn (Builder $b, $id) => $b->where('department_id', $id))
            ->when($q['search'] ?? null, fn (Builder $b, $search) => $b->where(
                fn (Builder $w) => $w->where('code', 'like', "%$search%")->orWhere('title', 'like', "%$search%")
            ))
            ->skip((int) ($q['skip'] ?? 0))->take((int) ($q['limit'] ?? 100))
            ->get();

        return CourseResource::collection($courses);
    }

    /**
     * Sections by name, for "pick a section" and section names in the timetable.
     * Not in FastAPI (the contract listed it as pending).
     */
    public function sections(Request $request): JsonResponse
    {
        $q = $request->validate(['department_id' => ['nullable', 'integer']]);

        $rows = Section::orderBy('name')->orderBy('id')
            ->when($q['department_id'] ?? null, fn (Builder $b, $id) => $b->where('department_id', $id))
            ->get(['id', 'name', 'department_id', 'student_count']);

        return response()->json($rows);
    }

    /**
     * A section's student count (new in PHP): makeup classes pick rooms by it, and a
     * section made by a timetable upload has none. The department's coordinator,
     * or an admin (not the HOD since 18 Dec). The sections list upload sets it for many at once.
     */
    public function updateSection(Request $request, int $sectionId): JsonResponse
    {
        $data = $request->validate(['student_count' => ['required', new NotBlankInteger, 'integer', 'min:1', 'max:'.Limits::MAX_SEATS]]);
        $section = Section::find($sectionId) ?? abort(404, 'Section not found');
        if (! Roles::managesDepartment($request->user(), $section->department_id)) {
            abort(403, "You can only change your own department's sections");
        }
        $section->update(['student_count' => (int) $data['student_count']]);

        return response()->json($section->only(['id', 'name', 'department_id', 'student_count']));
    }

    /**
     * Teachers by name, for teacher names in the timetable and the users screen's
     * "link this account" picker. user_id (null while no account is linked) and
     * ?unlinked are for admins and coordinators (who use that screen): other users
     * get id, name, department_id.
     * Not in FastAPI.
     */
    public function teachers(Request $request): JsonResponse
    {
        $q = $request->validate(['department_id' => ['nullable', 'integer'], 'unlinked' => ['sometimes', 'in:true,false,1,0']]);
        $seesLinks = in_array(Roles::of($request->user()), [Roles::ADMIN, Roles::COORDINATOR], true);

        $rows = Teacher::orderBy('name')->orderBy('id')
            ->when($q['department_id'] ?? null, fn (Builder $b, $id) => $b->where('department_id', $id))
            ->when($seesLinks && in_array($q['unlinked'] ?? null, ['true', '1'], true), fn (Builder $b) => $b->whereNull('user_id'))
            ->get($seesLinks ? ['id', 'name', 'department_id', 'user_id'] : ['id', 'name', 'department_id']);

        return response()->json($rows);
    }

    /**
     * ?date= as given (its weekday must be ?day='s, if both are sent), or the next
     * $day on or after today. 422 for a mismatch.
     */
    private static function dateFor(?string $given, ?string $day): CarbonImmutable
    {
        if ($given !== null) {
            $date = CarbonImmutable::createFromFormat('!Y-m-d', $given, DayTime::LOCAL_TIMEZONE);
            if ($day !== null && $date->format('l') !== $day) {
                abort(422, "$given is a ".$date->format('l').", not a $day");
            }

            return $date;
        }
        $date = CarbonImmutable::now(DayTime::LOCAL_TIMEZONE)->startOfDay();
        while ($date->format('l') !== $day) {
            $date = $date->addDay();
        }

        return $date;
    }

    /**
     * "07:00" or "7:00" -> "07:00:00": a 24-hour time, as the page's time picker sends
     * it (and as FastAPI read it); null if it isn't one. Seconds, if sent, are dropped
     * (rooms are booked by the minute). 00:00 to 23:59, so the end of the day is
     * "23:59", not "24:00". Not DayTime::parseTime(), which reads a timetable
     * sheet's "7:00" as 7 PM.
     */
    private static function clockTime(string $text): ?string
    {
        if (! preg_match('/^\s*(\d{1,2}):(\d{2})(?::\d{2})?\s*$/', $text, $m) || (int) $m[1] > 23 || (int) $m[2] > 59) {
            return null;
        }

        return sprintf('%02d:%02d:00', (int) $m[1], (int) $m[2]);
    }

    private function find(int $roomId): Room
    {
        return Room::find($roomId) ?? abort(404, 'Room not found');
    }

    /** The department exists, and the user may put a room in it (null = shared = admins only). */
    private static function checkDepartment(User $user, ?int $departmentId): void
    {
        if ($departmentId !== null && ! Department::whereKey($departmentId)->exists()) {
            abort(400, 'Department not found');
        }
        if (! Roles::managesDepartment($user, $departmentId)) {
            abort(403, self::OWN_DEPARTMENT);
        }
    }
}
