<?php

namespace App\Support;

use App\Models\Department;
use App\Models\Section;
use App\Models\User;

/**
 * A coordinator runs their own department's program only (Wajiha's coordinator
 * changes, point 12): the SE coordinator BSSE, not the BSIT or BSDS sections the
 * same timetable file has. The program is "BS" + the department's code, and a
 * section's program is the letters its name starts with ("BSSE - B35 V-A-Mor",
 * "BSSE-5A": BSSE), as on the Department Timetable page. Nothing is hardcoded to
 * one department: CS's coordinator gets BSCS. A department with no section of
 * that program is not limited (its coordinator sees all of its sections).
 */
final class Programs
{
    /** "BSSE - B35 V-A-Mor" -> "BSSE"; null for a name that starts with no letters. */
    public static function of(?string $sectionName): ?string
    {
        return preg_match('/^\s*([A-Za-z]+)/', (string) $sectionName, $m) ? strtoupper($m[1]) : null;
    }

    /** The program a coordinator is limited to, or null (not a coordinator, or nothing to limit to). */
    public static function forCoordinator(?User $user): ?string
    {
        if ($user === null || Roles::of($user) !== Roles::COORDINATOR || $user->department_id === null) {
            return null;
        }
        $code = Department::whereKey($user->department_id)->value('code');
        $program = $code ? 'BS'.strtoupper($code) : null;

        return $program && in_array($program, self::sectionsOf($user->department_id)->map(fn ($s) => self::of($s->name))->all(), true)
            ? $program : null;
    }

    /** The ids of the department's sections of that program. */
    public static function sectionIds(int $departmentId, string $program): array
    {
        return self::sectionsOf($departmentId)->filter(fn ($s) => self::of($s->name) === $program)->pluck('id')->all();
    }

    private static function sectionsOf(int $departmentId)
    {
        return Section::where('department_id', $departmentId)->get(['id', 'name']);
    }
}
