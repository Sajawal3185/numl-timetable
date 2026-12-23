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
 *  - Nobody changes their own role, except a coordinator handing over (below).
 *  - One HOD and one coordinator per department, and a HOD or coordinator must
 *    have a department. A second one is refused with the name of the first:
 *    change them back to teacher first.
 *  - An admin may do this for every department. A coordinator only for the
 *    staff of their own department, and only role and teacher record.
 *  - The HOD is an admin's alone: a coordinator can neither make a HOD nor
 *    send one back to teacher (403). A coordinator can only hand over the
 *    coordinator role.
 *  - Handing over: a coordinator who makes someone else coordinator becomes a
 *    teacher in the same step, so a department is never left without one and
 *    never has two.
 */
final class RoleChange
{
    /** Fields a coordinator may change on the users screen; the rest is for admins. */
    public const COORDINATOR_FIELDS = ['name', 'role', 'teacher_id'];

    private const LABELS = [Roles::HOD => 'a HOD', Roles::COORDINATOR => 'a coordinator'];

    /** May $actor see and change this account on the users screen? */
    public static function canManage(User $actor, User $user): bool
    {
        return match (Roles::of($actor)) {
            Roles::ADMIN => true,
            Roles::COORDINATOR => in_array($user->role, Roles::DEPARTMENT_STAFF, true)
                && $actor->department_id !== null && (int) $user->department_id === (int) $actor->department_id,
            default => false,
        };
    }

    /**
     * Sets $newRole on $user (not saved). When a coordinator hands over, $actor is
     * made a teacher here too (not saved either): the caller saves $actor before
     * checkLead() and before saving $user, so neither sees two coordinators.
     * Returns whether it handed over.
     */
    public static function apply(User $actor, User $user, string $newRole): bool
    {
        if ($newRole === $user->role) {
            return false;
        }
        if ($user->id === $actor->id) {
            abort(400, "You can't change your own role");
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

        if ($newRole === Roles::COORDINATOR && Roles::of($actor) === Roles::COORDINATOR) {
            $actor->role = Roles::TEACHER;   // hand over

            return true;
        }

        return false;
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