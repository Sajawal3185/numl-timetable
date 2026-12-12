<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Http\Requests\UpdateUserRequest;
use App\Http\Resources\AdminUserResource;
use App\Models\Department;
use App\Models\Section;
use App\Models\Teacher;
use App\Models\User;
use App\Services\RoleChange;
use App\Services\Security;
use App\Support\Identifiers;
use App\Support\Paging;
use App\Support\Roles;
use App\Support\Text;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Database\UniqueConstraintViolationException;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;

/**
 * The admin's users screen ("What We Need for a Fully Working Website", 5-C).
 * Not in FastAPI: new in PHP. Admins, and coordinators for their own department
 * (routes/api.php; the rules are in RoleChange).
 *
 *   GET /api/admin/users        filter by role / department, or only staff not linked yet
 *   PUT /api/admin/users/{id}   link a teacher record, give a staff role, set the department,
 *                               set a password (no-email accounts), fix a roll number
 *
 * Self-signup makes staff plain teachers with no teacher record. Linking is the
 * admin's "approval": it is what lets their timetable, swaps and makeup work.
 */
class AdminUserController extends Controller
{
    /** Accounts that may have a teacher record. Admins never have one. */
    private const STAFF_ROLES = Roles::DEPARTMENT_STAFF;

    /** Roles that teach, so they need a teacher record. A coordinator may not teach. */
    private const TEACHING_ROLES = [Roles::TEACHER, Roles::HOD];

    private const ROLL_TAKEN = 'That roll number belongs to another account';

    /**
     * Users by name. ?role=, ?department_id=, ?unlinked=true (teachers and HODs with
     * no teacher record: the ones waiting to be linked), ?search= (part of the name,
     * login ID, email or roll number; how an admin finds whose a roll number is when
     * signup says it is taken), ?skip=&limit= (X-Total-Count).
     * A coordinator sees only the teachers, HOD and coordinator of their own
     * department, whatever the filters say.
     */
    public function index(Request $request): JsonResponse
    {
        $q = $request->validate([
            'role' => ['nullable', 'string', 'in:'.implode(',', Roles::ALL)],
            'department_id' => ['nullable', 'integer'],
            'unlinked' => ['sometimes', 'in:true,false,1,0'],
            'search' => ['nullable', 'string', 'max:100'],
        ]);
        $me = $request->user();
        $search = Text::strip($q['search'] ?? '');

        $query = User::query()->with('teacher')->orderBy('name')
            ->when(Roles::of($me) !== Roles::ADMIN, fn (Builder $b) => $b
                ->where('department_id', $me->department_id)->whereIn('role', Roles::DEPARTMENT_STAFF))
            ->when($q['role'] ?? null, fn (Builder $b, $role) => $b->where('role', $role))
            ->when($q['department_id'] ?? null, fn (Builder $b, $id) => $b->where('department_id', $id))
            ->when(in_array($q['unlinked'] ?? null, ['true', '1'], true),
                fn (Builder $b) => $b->whereIn('role', self::TEACHING_ROLES)->whereDoesntHave('teacher'))
            ->when($search !== '', function (Builder $b) use ($search) {
                // Every column lowercased here, not trusted to be stored so (older rows,
                // admin-made accounts). LOWER() folds ASCII on SQLite; MySQL's utf8mb4
                // collation already ignores case, Urdu and accented letters included.
                $like = Text::likeContains(mb_strtolower($search));
                $b->where(fn (Builder $w) => $w
                    ->whereRaw("LOWER(name) LIKE ? ESCAPE '!'", [$like])
                    ->orWhereRaw("LOWER(identifier) LIKE ? ESCAPE '!'", [$like])
                    ->orWhereRaw("LOWER(email) LIKE ? ESCAPE '!'", [$like])
                    ->orWhereRaw("LOWER(roll_number) LIKE ? ESCAPE '!'", [$like]));
            });

        [$users, $total] = Paging::get($query, $request);

        return Paging::response(AdminUserResource::collection($users), $total);
    }

    /**
     * Changes only the fields sent:
     *   name           a corrected name (two letters or more: PersonName)
     *   role           teacher, hod or coordinator, for a teacher, HOD or coordinator
     *                  account; never your own; one HOD and one coordinator per
     *                  department (RoleChange). A coordinator who makes someone else
     *                  coordinator hands over: they are a teacher from then on.
     *   department_id  an existing department, or null (not for a HOD or coordinator;
     *                  for a student in a section, only that section's department)
     *   section_id     a student's section, which sets their department too; or null
     *   teacher_id     link this account to a teacher record (one account per record),
     *                  or null to unlink; staff accounts only
     *   password       a new password (8+ chars) for an account that can't reset its
     *                  own: no email, and not an admin; every older token stops working
     *   roll_number    a student's roll number (se-9244330), or null to free it for
     *                  the student it really belongs to; one account per roll number
     * A coordinator may send only name, role and teacher_id, for their own
     * department's staff; the rest is for admins.
     */
    public function update(UpdateUserRequest $request, int $userId): AdminUserResource
    {
        $data = $request->validated();
        $me = $request->user();
        if (Roles::of($me) !== Roles::ADMIN && array_diff(array_keys($data), RoleChange::COORDINATOR_FIELDS) !== []) {
            abort(403, 'A coordinator can change only name, role and teacher_id');
        }

        $oldRole = null;
        $handedOver = false;
        $user = DB::transaction(function () use ($data, $userId, $me, &$oldRole, &$handedOver) {
            $user = User::whereKey($userId)->lockForUpdate()->first() ?? abort(404, 'User not found');
            if (! RoleChange::canManage($me, $user)) {
                abort(404, 'User not found');   // another department's account: not theirs to see
            }
            $oldRole = $user->role;
            if (array_key_exists('name', $data)) {
                $user->name = trim($data['name']);
            }

            if (array_key_exists('role', $data)) {
                // The closure's own $me, read again under a lock: a hand over changes
                // it too, and two requests from the same coordinator must queue here.
                $me = User::whereKey($me->id)->lockForUpdate()->first();
                $handedOver = RoleChange::apply($me, $user, $data['role']);
                if ($handedOver) {
                    $me->save();   // first, so checkLead() and the unique index see one coordinator
                }
            }

            // First, so a department sent with it is checked against the NEW section.
            if (array_key_exists('section_id', $data)) {
                if ($user->role !== Roles::STUDENT) {
                    abort(400, 'Only a student has a section');
                }
                $section = $data['section_id'] === null ? null : (Section::find($data['section_id']) ?? abort(400, 'Section not found'));
                $user->section_id = $section?->id;
                if ($section !== null) {
                    $user->department_id = $section->department_id;   // like signup: the section's department
                }
            }

            if (array_key_exists('department_id', $data)) {
                if ($data['department_id'] !== null && ! Department::whereKey($data['department_id'])->exists()) {
                    abort(400, 'Department not found');
                }
                // A student's department comes from their section; changing only one
                // of the two would leave them in a section of another department.
                if ($user->role === Roles::STUDENT && $user->section_id !== null
                    && ($data['department_id'] === null
                        || (int) Section::whereKey($user->section_id)->value('department_id') !== (int) $data['department_id'])) {
                    abort(400, "A student's department must match their section's department");
                }
                $user->department_id = $data['department_id'];
            }
            // Only when this request changes them: an old HOD saved without a
            // department (before the rule) can still get other edits, such as a
            // teacher record; an admin gives them a department.
            if ($user->isDirty(['role', 'department_id'])) {
                RoleChange::checkLead($user);
            }
            // A new password, from an admin only (a coordinator may send only role and
            // teacher_id: RoleChange::COORDINATOR_FIELDS, checked before this). Only for
            // accounts without an email (admin-made staff, roster students), which can't
            // use forgot-password: the admin sets one and tells them. Old sessions end.
            // Never for an account with an email (it has forgot-password, and this would
            // be a way into it), and never an admin's: an admin is neither made nor
            // changed here (RoleChange refuses role "admin" and any admin account), so
            // an admin's password only changes through forgot-password or the
            // admin:reset-password command. The password is never logged; the fact is.
            if (array_key_exists('password', $data)) {
                // The admin check first: an admin with an email gets the admin message.
                if ($oldRole === Roles::ADMIN || $user->role === Roles::ADMIN) {
                    abort(400, "An admin's password can't be set here");
                }
                if ($user->email !== null) {
                    abort(400, 'This account has an email: its owner uses Forgot password');
                }
                $user->password_hash = Security::hashPassword($data['password']);
                $user->token_version = (int) $user->token_version + 1;
            }
            if (array_key_exists('roll_number', $data)) {
                $user->roll_number = $this->rollNumber($user, $data['roll_number']);
            }
            try {
                $user->save();
            } catch (UniqueConstraintViolationException) {   // taken by another account a moment ago
                abort(409, array_key_exists('roll_number', $data) ? self::ROLL_TAKEN
                    : 'Someone else got that role a moment ago. Reload and try again.');
            }

            if (array_key_exists('teacher_id', $data)) {
                $this->link($me, $user, $data['teacher_id']);
            }

            return $user;
        });

        if ($user->role !== $oldRole) {   // audit trail, only after the change was saved
            Log::info('Role changed', ['user_id' => $user->id, 'from' => $oldRole, 'to' => $user->role,
                'by' => $me->id]);
        }
        if ($handedOver) {
            Log::info('Role changed', ['user_id' => $me->id, 'from' => Roles::COORDINATOR, 'to' => Roles::TEACHER,
                'by' => $me->id, 'handed_over_to' => $user->id]);
        }
        if (array_key_exists('password', $data)) {   // never the password itself
            Log::info('Password set by admin', ['user_id' => $user->id, 'by' => $me->id]);
        }

        return new AdminUserResource($user->fresh('teacher'));
    }

    /**
     * The checked roll number for this student, or null. Someone else may have
     * signed up with a student's roll number; signup then answers 409 "ask your
     * admin", and this is how the admin frees or corrects it.
     */
    private function rollNumber(User $user, ?string $raw): ?string
    {
        if ($user->role !== Roles::STUDENT) {
            abort(400, 'Only student accounts have a roll number');
        }
        if ($raw === null) {
            return null;
        }
        $roll = Identifiers::normalize($raw);
        if (! preg_match(Identifiers::ROLL_NUMBER_PATTERN, $roll)) {
            abort(400, 'Roll number should look like se-9244330');
        }
        // A roster student's identifier is their roll number, so both columns count.
        $taken = User::whereKeyNot($user->id)
            ->where(fn (Builder $b) => $b->where('roll_number', $roll)->orWhere('identifier', $roll))->exists();
        if ($taken) {
            abort(409, self::ROLL_TAKEN);
        }

        return $roll;
    }

    /** Points the teacher record at this account (and frees the record it had before), or unlinks. */
    private function link(User $me, User $user, ?int $teacherId): void
    {
        if ($teacherId === null) {
            Teacher::where('user_id', $user->id)->update(['user_id' => null]);

            return;
        }
        if (! in_array($user->role, self::STAFF_ROLES, true)) {
            abort(400, 'Only staff accounts can be linked to a teacher record');
        }
        $teacher = Teacher::whereKey($teacherId)->lockForUpdate()->first() ?? abort(400, 'Teacher not found');
        RoleChange::checkTeacherRecord($me, $teacher);
        if ($teacher->user_id !== null && $teacher->user_id !== $user->id) {
            abort(409, 'That teacher record is already linked to another account');
        }

        Teacher::where('user_id', $user->id)->whereKeyNot($teacher->id)->update(['user_id' => null]);
        $teacher->update(['user_id' => $user->id]);
    }
}
