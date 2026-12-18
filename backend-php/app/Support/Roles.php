<?php

namespace App\Support;

use App\Models\User;

/**
 * Role names and groups. PHP twin of the top of backend/app/core/permissions.py.
 * Routes use them through the role middleware.
 *
 * Who is who:
 *   admin        manages every department.
 *   coordinator  manages operational work in their department.
 *   hod          manages their department and handles swap approvals.
 *   teacher      views own timetable and requests swaps/makeup classes.
 *   student      views their own section's timetable.
 */
final class Roles
{
    public const STUDENT = 'student';

    public const TEACHER = 'teacher';

    public const HOD = 'hod';

    public const COORDINATOR = 'coordinator';

    public const ADMIN = 'admin';

    /** Every role that exists. */
    public const ALL = [
        self::STUDENT,
        self::TEACHER,
        self::HOD,
        self::COORDINATOR,
        self::ADMIN,
    ];

    /** Staff roles. */
    public const STAFF = [
        self::TEACHER,
        self::HOD,
        self::COORDINATOR,
        self::ADMIN,
    ];

    /**
     * Roles allowed to perform timetable management actions
     * that may include supervisory permissions such as swap approvals.
     */
    public const ADMINS = [
        self::HOD,
        self::COORDINATOR,
        self::ADMIN,
    ];

    /**
     * Roles allowed to perform department operational changes.
     */
    public const OPERATORS = [
        self::HOD,
        self::COORDINATOR,
        self::ADMIN,
    ];

    /** One HOD and one coordinator per department. */
    public const DEPARTMENT_LEADS = [
        self::HOD,
        self::COORDINATOR,
    ];

    /** Roles a HOD or coordinator account can be moved between. */
    public const DEPARTMENT_STAFF = [
        self::TEACHER,
        self::HOD,
        self::COORDINATOR,
    ];

    /** Standard permission-denied message. */
    public const DENIED = 'You do not have permission for this action';

    /** Returns the user's role as a lowercase string. */
    public static function of(User $user): string
    {
        return strtolower((string) $user->role);
    }

    /** Converts a role array into a comma-separated middleware value. */
    public static function list(array $roles): string
    {
        return implode(',', $roles);
    }

    /**
     * Checks whether a user manages a department.
     * HOD and coordinator can manage their own department.
     * Admin can manage every department.
     */
    public static function managesDepartment(
        User $user,
        int|string|null $departmentId
    ): bool {
        $role = self::of($user);

        if ($role === self::ADMIN) {
            return true;
        }

        return in_array($role, self::DEPARTMENT_LEADS, true)
            && $departmentId !== null
            && $user->department_id !== null
            && (int) $user->department_id === (int) $departmentId;
    }

    /**
     * HOD and coordinator can perform operational changes
     * in their own department. Admin can manage every department.
     */
    public static function canOperateDepartment(
        User $user,
        int|string|null $departmentId
    ): bool {
        $role = self::of($user);

        if ($role === self::ADMIN) {
            return true;
        }

        return in_array($role, self::DEPARTMENT_LEADS, true)
            && $departmentId !== null
            && $user->department_id !== null
            && (int) $user->department_id === (int) $departmentId;
    }
}
