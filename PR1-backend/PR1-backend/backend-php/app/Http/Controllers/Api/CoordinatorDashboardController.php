<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\Department;
use App\Models\Event;
use App\Models\MakeupClass;
use App\Models\Room;
use App\Models\Section;
use App\Models\SwapRequest;
use App\Models\TimetableEntry;
use App\Models\User;
use App\Support\DayTime;
use App\Support\Roles;
use Carbon\CarbonImmutable;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

/**
 * The coordinator's dashboard: one small summary of THEIR department, so the
 * home page can show a number on each button (pending swaps, staff to link,
 * sections without a student count ...). Read-only: everything it counts is
 * changed through the existing endpoints (swaps, makeup, rooms, events, ...).
 *
 * Only a coordinator may call it (the route's role middleware), and it only
 * ever counts the caller's own department: there is no department_id input.
 */
class CoordinatorDashboardController extends Controller
{
    public function show(Request $request): JsonResponse
    {
        /** @var User $user */
        $user = $request->user();
        if ($user->department_id === null) {
            abort(422, 'Your account has no department yet. Ask an admin to set it.');
        }
        $deptId = (int) $user->department_id;
        $department = Department::findOrFail($deptId);

        // Staff of the department: teachers, the HOD and the coordinator.
        $staff = User::where('department_id', $deptId)
            ->whereIn('role', Roles::DEPARTMENT_STAFF)
            ->where('is_active', true);
        $hod = (clone $staff)->where('role', Roles::HOD)->first();

        $sectionIds = Section::where('department_id', $deptId)->select('id');
        $today = CarbonImmutable::now(DayTime::LOCAL_TIMEZONE)->toDateString();

        return response()->json([
            'department' => ['id' => $department->id, 'name' => $department->name, 'code' => $department->code],
            'staff' => [
                'total' => (clone $staff)->count(),
                // Accounts with no teacher record yet: their classes do not show up for them.
                'unlinked' => (clone $staff)->whereDoesntHave('teacher')->count(),
                'hod' => $hod?->name,
            ],
            'swaps' => [
                'pending' => SwapRequest::where('status', 'pending')
                    ->whereHas('requester', fn ($q) => $q->where('department_id', $deptId))
                    ->count(),
            ],
            'makeups' => [
                'scheduled' => MakeupClass::where('status', 'scheduled')->whereIn('section_id', $sectionIds)->count(),
            ],
            'timetable' => [
                'classes' => TimetableEntry::whereIn('section_id', $sectionIds)->count(),
            ],
            'rooms' => [
                'total' => Room::where('department_id', $deptId)->count(),
                'without_capacity' => Room::where('department_id', $deptId)
                    ->where(fn ($q) => $q->whereNull('capacity')->orWhere('capacity', '<=', 0))->count(),
            ],
            'sections' => [
                'total' => Section::where('department_id', $deptId)->count(),
                // Makeup classes cannot pick a room for a section without a student count.
                'without_student_count' => Section::where('department_id', $deptId)
                    ->where(fn ($q) => $q->whereNull('student_count')->orWhere('student_count', '<=', 0))->count(),
            ],
            'events' => [
                'upcoming' => Event::where('department_id', $deptId)
                    ->whereRaw('COALESCE(end_date, start_date) >= ?', [$today])->count(),
            ],
        ]);
    }
}
