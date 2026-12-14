<?php

namespace App\Support;

use App\Models\User;

/**
 * Role names and groups. PHP twin of the top of backend/app/core/permissions.py.
 * Routes use them through the role middleware: ->middleware('role:'.Roles::list(Roles::STAFF)),
 * or simply ->middleware('role:hod,admin').
 *
 * Who is who (decided 3 Dec):
 *   admin        the five of us (personal emails, made by `admin:create`). Every
 *                department. Never given or taken through the API.
 *   coordinator  one per department: runs that department's Timetable (users,
 *                HOD, rooms, timetable, swaps, makeups, events). A teacher who was
 *                promoted; may or may not teach.
 *   hod          one per department: that department's swaps, makeups, events,
 *                rooms and timetable, as before.
 *   teacher      anyone who signed up with name@numl.edu.pk.
 *   student      their own section's timetable. (The Archive: past papers,
 *                lectures, GPA, software, lives in the numl-archive repository.)
 */
final class Roles
{
    public const STUDENT = 'student';

    public const TEACHER = 'teacher';

    public const HOD = 'hod';

    public const COORDINATOR = 'coordinator';

    public const ADMIN = 'admin';

    /** Every role that exists. A 'role:' name outside this list is a typo (RoleNamesTest). */
    public const ALL = [self::STUDENT, self::TEACHER, self::HOD, self::COORDINATOR, self::ADMIN];

    /** May upload files, manage software, request makeups. */
    public const STAFF = [self::TEACHER, self::HOD, self::COORDINATOR, self::ADMIN];

    /**
     * WARNING: NOT "the admins". This is everyone who manages TIMETABLE data:
     * rooms, events, timetable imports and swaps, so it includes HODs and
     * coordinators. A HOD or coordinator only for their own department
     * (managesDepartment()). Kept under
     * this name because routes on 20+ branches already use it (review of #136).
     */
    public const ADMINS = [self::HOD, self::COORDINATOR, self::ADMIN];

    /** One of each per department (a unique index on users), and never both. */
    public const DEPARTMENT_LEADS = [self::HOD, self::COORDINATOR];

    /** Roles a HOD or coordinator account can be moved between (never student or admin). */
    public const DEPARTMENT_STAFF = [self::TEACHER, self::HOD, self::COORDINATOR];

    /** The one 403 message every role check uses (test_role_checks.py). */
    public const DENIED = 'You do not have permission for this action';

    /** The role as a lowercase string, always read from the database row. */
    public static function of(User $user): string
    {
        return strtolower((string) $user->role);
    }

    /** "teacher,hod,admin" for use in a route: 'role:'.Roles::list(Roles::STAFF) */
    public static function list(array $roles): string
    {
        return implode(',', $roles);
    }

    /**
     * An admin (every department), or the HOD or coordinator OF this department.
     * A null department (a shared room, a university-wide event) is admins only.
     */
    public static function managesDepartment(User $user, int|string|null $departmentId): bool
    {
        $role = self::of($user);
        if ($role === self::ADMIN) {
            return true;
        }

        return in_array($role, self::DEPARTMENT_LEADS, true)
            && $departmentId !== null && $user->department_id !== null
            && (int) $user->department_id === (int) $departmentId;
    }
}
