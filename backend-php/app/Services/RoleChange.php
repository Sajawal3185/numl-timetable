<?php

namespace App\Services;

use App\Models\Department;
use App\Models\Teacher;
use App\Models\User;
use App\Support\Roles;

/**
 * Who may change whose role on the users screen (decided 3 Dec). The rules in
 * one place, for PUT /api/admin/users/{id} and POST /api/auth/users:
 *
 *  - Only teacher, HOD and coordinator accounts move, and only between those
 *    three. Students keep their role (their email proves it); admins are made
 *    and kept by the `admin:create` command, never through the API.
 *  - Nobody changes their own role.
 *  - One HOD and one coordinator per department, and a HOD or coordinator must
 *    have a department. A second one is refused with the name of the first:
 *    change them back to teacher first.
 *  - An admin may do this for every department, any of the three roles.
 *  - The HOD (web_hod.docx, R23-R25): only the role, only of their own
 *    department's teachers and coordinator, and only teacher <-> coordinator.
 *    So the HOD appoints and removes the coordinator, and nothing else.
 *  - A coordinator (Q8, decided 18 Dec): no role at all, only names and teacher
 *    records of their department's staff. Before 18 Dec a coordinator could
 *    also set the HOD and hand over their own role; both went, because a
 *    coordinator who could demote the HOD reviewing their timetable would make
 *    the HOD's review mean nothing. HODs are set by an admin only.
 */
final class RoleChange
{
    /** Fields a coordinator may change on the users screen; the rest is for admins. */
    public const COORDINATOR_FIELDS = ['name', 'teacher_id'];

    /** The one field a HOD may change: the role (teacher <-> coordinator). */
    public const HOD_FIELDS = ['role'];

    /** The roles a HOD moves an account between. */
    public const HOD_ROLES = [Roles::TEACHER, Roles::COORDINATOR];

    /** Which fields each non-admin role may send (an admin may send any). */
    public static function allowedFields(User $actor): ?array
    {
        return match (Roles::of($actor)) {
            Roles::ADMIN => null,   // every field
            Roles::HOD => self::HOD_FIELDS,
            default => self::COORDINATOR_FIELDS,
        };
    }

    /** The 403 message for a field outside allowedFields(). */
    public static function fieldsRefusal(User $actor): string
    {
        return Roles::of($actor) === Roles::HOD
            ? 'A HOD can change only role'
            : 'A coordinator can change only name and teacher_id';
    }

    private const LABELS = [Roles::HOD => 'a HOD', Roles::COORDINATOR => 'a coordinator'];

    /** May $actor see and change this account on the users screen? */
    public static function canManage(User $actor, User $user): bool
    {
        $ownDepartment = $actor->department_id !== null && (int) $user->department_id === (int) $actor->department_id;

        return match (Roles::of($actor)) {
            Roles::ADMIN => true,
            // the department's teachers and its coordinator: whom the HOD appoints from and removes
            Roles::HOD => $ownDepartment && in_array($user->role, self::HOD_ROLES, true),
            // the department's staff, for names and teacher records (no roles: Q8)
            Roles::COORDINATOR => $ownDepartment && in_array($user->role, Roles::DEPARTMENT_STAFF, true),
            default => false,
        };
    }

    /**
     * Sets $newRole on $user (not saved). The caller then runs checkLead() (one
     * HOD and one coordinator per department) and saves.
     */
    public static function apply(User $actor, User $user, string $newRole): void
    {
        if ($newRole === $user->role) {
            return;
        }
        if ($user->id === $actor->id) {
            abort(400, "You can't change your own role");
        }
        if (Roles::of($actor) === Roles::HOD
            && ! (in_array($user->role, self::HOD_ROLES, true) && in_array($newRole, self::HOD_ROLES, true))) {
            abort(403, 'A HOD can only make a teacher coordinator, or a coordinator teacher');
        }
        if (! in_array($user->role, Roles::DEPARTMENT_STAFF, true)) {
            abort(400, 'Only teacher, HOD and coordinator accounts can change role');
        }
        if (! in_array($newRole, Roles::DEPARTMENT_STAFF, true)) {
            abort(400, 'role must be one of: '.implode(', ', Roles::DEPARTMENT_STAFF));
        }
        // The HOD is an admin's to set or remove. The page hides these buttons from a
        // coordinator, but the page is not the guard: this is.
        if (Roles::of($actor) !== Roles::ADMIN && ($newRole === Roles::HOD || $user->role === Roles::HOD)) {
            abort(403, 'Only an admin can make someone a HOD or send a HOD back to teacher');
        }
        $user->role = $newRole;
    }

    /**
     * After every change: a HOD or coordinator needs a department, and is the
     * only one of their kind there. 400 / 409 with a message the screen can show.
     */
    public static function checkLead(User $user): void
    {
        if (! in_array($user->role, Roles::DEPARTMENT_LEADS, true)) {
            return;
        }
        if ($user->department_id === null) {
            // A HOD without a department could never decide any swap (BE-07).
            abort(400, "department_id is required when role is {$user->role}");
        }
        $other = User::where('role', $user->role)->where('department_id', $user->department_id)
            ->when($user->exists, fn ($q) => $q->whereKeyNot($user->id))->first();
        if ($other !== null) {
            $code = Department::whereKey($user->department_id)->value('code') ?? 'This department';
            abort(409, self::alreadyHas($code, $user->role, $other->name));
        }
    }

    /** "SE already has a HOD (Ms. Sara Khan). Change them back to teacher first." */
    public static function alreadyHas(string $departmentCode, string $role, ?string $name): string
    {
        $who = $name !== null && $name !== '' ? " ($name)" : '';

        $label = self::LABELS[$role] ?? "a $role";   // a lead role added later still reads well

        return "$departmentCode already has $label$who. Change them back to teacher first.";
    }

    /** A coordinator links only teacher records of their own department. */
    public static function checkTeacherRecord(User $actor, Teacher $teacher): void
    {
        if (Roles::of($actor) === Roles::ADMIN) {
            return;
        }
        if ($teacher->department_id === null || (int) $teacher->department_id !== (int) $actor->department_id) {
            abort(403, 'That teacher record belongs to another department');
        }
    }
}