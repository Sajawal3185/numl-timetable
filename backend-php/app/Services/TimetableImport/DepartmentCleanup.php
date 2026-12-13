<?php

namespace App\Services\TimetableImport;

use App\Models\Course;
use App\Models\MakeupClass;
use App\Models\PendingSignup;
use App\Models\Room;
use App\Models\Section;
use App\Models\Teacher;
use App\Models\User;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Support\Facades\DB;

/**
 * After an upload that replaces a department's timetable, the department keeps
 * only what the new timetable uses. Without this the old file's sections,
 * rooms, courses and teachers stayed: the Program filter still listed
 * programs the new file doesn't have, and the teacher lists old names.
 *
 * Only the department's own rows go, and only when nothing else needs them:
 *   sections  with no class in the new timetable. Their students pick their
 *             section again (section_id becomes NULL); their makeups and
 *             unfinished signups go with them.
 *   courses   used by no class (any department's: codes are shared), makeup,
 *             exam paper, lecture material or software tool. The archive's
 *             uploads are never lost.
 *   teachers  used by no class, makeup or swap request, and not linked to an
 *             account or given an email (staff list): those are people.
 *   rooms     used by no class (any department's) or makeup. A shared room
 *             (no department) stays.
 * Run it inside the upload's transaction, after TimetableLoader::load().
 */
final class DepartmentCleanup
{
    private const CHUNK = 500;

    /**
     * @return array{sections_removed: int, students_unassigned: int, makeups_removed: int,
     *               courses_removed: int, teachers_removed: int, rooms_removed: int}
     */
    public static function run(int $departmentId): array
    {
        $out = ['sections_removed' => 0, 'students_unassigned' => 0, 'makeups_removed' => 0,
            'courses_removed' => 0, 'teachers_removed' => 0, 'rooms_removed' => 0];

        // Sections first: their makeups then no longer hold on to courses, teachers and rooms.
        $sections = Section::where('department_id', $departmentId)
            ->whereNotExists(self::using('timetable_entries', 'section_id', 'sections'))
            ->pluck('id')->all();
        foreach (array_chunk($sections, self::CHUNK) as $ids) {
            // The foreign keys would do these three too; done here so the report can count them.
            $out['students_unassigned'] += User::whereIn('section_id', $ids)->update(['section_id' => null]);
            $out['makeups_removed'] += MakeupClass::whereIn('section_id', $ids)->delete();
            PendingSignup::whereIn('section_id', $ids)->delete();
            $out['sections_removed'] += Section::whereIn('id', $ids)->delete();
        }

        $out['courses_removed'] = self::delete(Course::where('department_id', $departmentId)
            ->whereNotExists(self::using('timetable_entries', 'course_id', 'courses'))
            ->whereNotExists(self::using('makeup_classes', 'course_id', 'courses'))
            ->whereNotExists(self::using('exam_papers', 'course_id', 'courses'))
            ->whereNotExists(self::using('lecture_materials', 'course_id', 'courses'))
            ->whereNotExists(self::using('software_resources', 'course_id', 'courses')));

        $out['teachers_removed'] = self::delete(Teacher::where('department_id', $departmentId)
            ->whereNull('user_id')->whereNull('email')
            ->whereNotExists(self::using('timetable_entries', 'teacher_id', 'teachers'))
            ->whereNotExists(self::using('makeup_classes', 'teacher_id', 'teachers'))
            ->whereNotExists(self::using('swap_requests', 'requester_teacher_id', 'teachers')));

        $out['rooms_removed'] = self::delete(Room::where('department_id', $departmentId)
            ->whereNotExists(self::using('timetable_entries', 'room_id', 'rooms'))
            ->whereNotExists(self::using('makeup_classes', 'room_id', 'rooms')));

        return $out;
    }

    /**
     * For the check before saving: the department's sections the file doesn't
     * name, and how many students are in them.
     *
     * @param  list<string>  $fileSections  the section names the file uses
     * @return array{sections_to_remove: list<string>, students_to_reassign: int}
     */
    public static function preview(?int $departmentId, array $fileSections): array
    {
        if ($departmentId === null) {
            return ['sections_to_remove' => [], 'students_to_reassign' => 0];
        }
        $keep = array_flip(array_map(fn ($n) => mb_strtolower($n), $fileSections));
        $gone = Section::where('department_id', $departmentId)->orderBy('name')->get(['id', 'name'])
            ->reject(fn (Section $s) => isset($keep[mb_strtolower($s->name)]));

        return [
            'sections_to_remove' => $gone->pluck('name')->values()->all(),
            'students_to_reassign' => $gone->isEmpty() ? 0 : User::whereIn('section_id', $gone->pluck('id'))->count(),
        ];
    }

    /** "No row of $table points at this one": for whereNotExists. */
    private static function using(string $table, string $column, string $outer): \Closure
    {
        return fn ($q) => $q->select(DB::raw(1))->from($table)->whereColumn("$table.$column", "$outer.id");
    }

    private static function delete(Builder $query): int
    {
        $removed = 0;
        foreach (array_chunk($query->pluck('id')->all(), self::CHUNK) as $ids) {
            $removed += $query->getModel()->newQuery()->whereIn('id', $ids)->delete();
        }

        return $removed;
    }
}
