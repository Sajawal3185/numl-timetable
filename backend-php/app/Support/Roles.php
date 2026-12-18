<?php

namespace App\Support;

use App\Models\User;

/**
 * Role names and groups. PHP twin of the top of backend/app/core/permissions.py.
 * Routes use them through the role middleware: ->middleware('role:'.Roles::list(Roles::STAFF)),
 * or simply ->middleware('role:hod,admin').
 *
 * Who is who (decided 3 Dec; the HOD's part changed 18 Dec, web_hod.docx):
 *   admin        the five of us (personal emails, made by `admin:create`). Every
 *                department. Never given or taken through the API.
 *   coordinator  one per department: runs that department's Timetable (rooms,
 *                timetable, swaps, makeups, events, staff names and teacher
 *                records). A teacher who was promoted; teaches like any teacher.
 *   hod          one per department: a teacher who REVIEWS. Approves or rejects
 *                the coordinator's timetable, appoints and removes the
 *                coordinator, and decides the coordinator's own swaps and
 *                makeups. Writes no department data itself (HodReadOnlyTest).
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
     * rooms, events, timetable imports, sections and swaps, so it includes
     * coordinators. A coordinator only for their own department
     * (managesDepartment()). Kept under this name because routes on 20+
     * branches already use it (review of #136).
     *
     * The HOD left this group on 18 Dec (web_hod.docx: "Hod can never make
     * changes directly into timetable"; no rooms, events or sections either).
     * Removing them HERE, rather than route by route, means every write route
     * that used the group refuses a HOD with the same 403, and a route added
     * later can't let one in by copying an old line.
     */
    public const ADMINS = [self::COORDINATOR, self::ADMIN];

    /** One of each per department (a unique index on users), and never both. */
    public const DEPARTMENT_LEADS = [self::HOD, self::COORDINATOR];

    /** Roles a HOD or coordinator account can be moved between (never student or admin). */
    public const DEPARTMENT_STAFF = [self::TEACHER, self::HOD, self::COORDINATOR];

    /**
     * Roles that teach classes (a teacher record of their own): they request
     * swaps and makeups, and accept or decline a swap of their class. The HOD
     * "works exactly as a normal teacher" there (web_hod.docx R33, R40) and
     * coordinators teach too (Q6, 18 Dec).
     */
    public const TEACHING = [self::TEACHER, self::HOD, self::COORDINATOR];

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
     * An admin (every department), or the coordinator OF this department: who may
     * WRITE a department's data. A null department (a shared room, a
     * university-wide event) is admins only. Not the HOD (since 18 Dec): see
     * leadsDepartment() for what the HOD of a department may do.
     */
    public static function managesDepartment(User $user, int|string|null $departmentId): bool
    {
        $role = self::of($user);
        if ($role === self::ADMIN) {
            return true;
        }

        return $role === self::COORDINATOR && self::isOwnDepartment($user, $departmentId);
    }

    /**
     * An admin, or the HOD or coordinator OF this department. Only for what both
     * leads may do: READ the department's pending timetable and its staff list.
     * Never use it to allow a write: managesDepartment() is for that.
     */
    public static function leadsDepartment(User $user, int|string|null $departmentId): bool
    {
        $role = self::of($user);
        if ($role === self::ADMIN) {
            return true;
        }

        return in_array($role, self::DEPARTMENT_LEADS, true) && self::isOwnDepartment($user, $departmentId);
    }

    /** True when the user belongs to this (non-null) department. */
    public static function isOwnDepartment(User $user, int|string|null $departmentId): bool
    {
        return $departmentId !== null && $user->department_id !== null
            && (int) $user->department_id === (int) $departmentId;
    }
}
