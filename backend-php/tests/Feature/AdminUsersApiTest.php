<?php

namespace Tests\Feature;

use App\Models\Department;
use App\Models\Section;
use App\Models\Teacher;
use App\Models\User;
use App\Rules\PersonName;
use Illuminate\Support\Facades\Log;
use Tests\TestCase;

/** GET/PUT /api/admin/users, GET /api/sections, GET /api/teachers (new in PHP, "Fully Working Website" 5-C). */
class AdminUsersApiTest extends TestCase
{
    private Department $se;

    private Department $cs;

    private User $admin;

    protected function setUp(): void
    {
        parent::setUp();

        $this->se = Department::factory()->create(['name' => 'Software Engineering', 'code' => 'SE']);
        $this->cs = Department::factory()->create(['name' => 'Computer Science', 'code' => 'CS']);
        $this->admin = User::factory()->role('admin')->create(['name' => 'Admin']);
    }

    // ------------------------------------------------------------ list

    public function test_admin_lists_users_with_filters_and_paging(): void
    {
        $linked = User::factory()->role('teacher')->create(['name' => 'B Linked', 'department_id' => $this->se->id, 'email' => 'b@numls.edu.pk']);
        Teacher::factory()->create(['user_id' => $linked->id, 'department_id' => $this->se->id]);
        $waiting = User::factory()->role('teacher')->create(['name' => 'A Waiting', 'department_id' => $this->se->id]);
        User::factory()->role('student')->create(['name' => 'C Student', 'department_id' => $this->cs->id]);
        $this->asUser($this->admin);

        $all = $this->getJson('/api/admin/users')->assertOk()->assertHeader('X-Total-Count', '4');
        $this->assertSame(['A Waiting', 'Admin', 'B Linked', 'C Student'], array_column($all->json(), 'name'));
        $this->assertSame(['id', 'name', 'role', 'identifier', 'department_id', 'section_id', 'teacher_id', 'email', 'email_verified', 'is_active', 'roll_number'],
            array_keys($all->json(0)));
        $this->assertArrayNotHasKey('password_hash', $all->json(0));

        $this->assertSame(['A Waiting', 'B Linked'], array_column($this->getJson('/api/admin/users?role=teacher')->json(), 'name'));
        $this->assertSame(['C Student'], array_column($this->getJson("/api/admin/users?department_id={$this->cs->id}")->json(), 'name'));
        // teachers/HODs not linked yet: the ones the admin has to link (admins never have a teacher record)
        $this->assertSame([$waiting->id], array_column($this->getJson('/api/admin/users?unlinked=true')->json(), 'id'));
        // coordinators teach too (Q6, 18 Dec): one without a record is listed for linking
        $coordinator = User::factory()->role('coordinator')->create(['department_id' => $this->se->id]);
        $this->assertEqualsCanonicalizing([$waiting->id, $coordinator->id], array_column($this->getJson('/api/admin/users?unlinked=true')->json(), 'id'));
        $coordinator->delete();
        $this->assertCount(1, $this->getJson('/api/admin/users?limit=1&skip=1')->json());
        $this->getJson('/api/admin/users?role=boss')->assertStatus(422);
    }

    public function test_search_by_name_login_email_or_roll_number(): void
    {
        User::factory()->student()->create(['name' => 'Ali Hassan', 'identifier' => 'numl-f24-26789',
            'email' => 'numl-f24-26789@numls.edu.pk', 'roll_number' => 'se-9244330', 'department_id' => $this->se->id]);
        User::factory()->student()->create(['name' => 'Hina Malik', 'identifier' => 'cs-9255101', 'roll_number' => null]);
        User::factory()->teacher()->create(['name' => 'Dr. 100% Sure', 'identifier' => 'tr-1', 'department_id' => $this->se->id]);
        $this->asUser($this->admin);
        $names = fn (string $q) => array_column($this->getJson('/api/admin/users?'.$q)->assertOk()->json(), 'name');

        $this->assertSame(['Ali Hassan'], $names('search=SE-9244'));          // roll number, any case
        $this->assertSame(['Ali Hassan'], $names('search=f24-26789'));        // login ID / email
        $this->assertSame(['Hina Malik'], $names('search=%20%20hina%20'));          // name, trimmed
        $this->assertSame(['Dr. 100% Sure'], $names('search=%25'));           // % is a plain character
        $this->assertSame([], $names('search=_'));                            // and so is _
        $this->assertSame(['Ali Hassan'], $names('search=hassan&role=student'));  // with the other filters
        $this->getJson('/api/admin/users?search='.str_repeat('x', 101))->assertStatus(422);

        // a coordinator searches their own department's staff only
        $this->asRole('coordinator', ['department_id' => $this->se->id, 'name' => 'Coord']);
        $this->assertSame(['Dr. 100% Sure'], $names('search=sure'));
        $this->assertSame([], $names('search=hassan'));
        $this->assertSame([], $names('search=hassan&role=student'));   // asking for students doesn't widen it
    }

    public function test_search_edge_cases(): void   // review of #143
    {
        User::factory()->teacher()->create(['name' => 'Wow! Teacher', 'identifier' => 'tr-1']);
        User::factory()->teacher()->create(['name' => 'Wow Teacher', 'identifier' => 'tr-2']);
        User::factory()->student()->create(['name' => 'Old Row', 'identifier' => 'OLD-ID', 'email' => 'Old.Row@Numls.edu.pk']);
        $this->asUser($this->admin);
        $names = fn (string $q) => array_column($this->getJson('/api/admin/users?'.$q)->assertOk()->json(), 'name');
        $all = count($names(''));

        $this->assertSame(['Wow! Teacher'], $names('search=!'));             // ! is a plain character too (the ESCAPE one)
        $this->assertSame(['Wow! Teacher'], $names('search=w!'));
        $this->assertCount($all, $names('search=%20%20%20'));                // spaces only: no search
        $this->assertSame(['Old Row'], $names('search=old-id'));             // stored in capitals: still found
        $this->assertSame(['Old Row'], $names('search=old.row@'));

        // the total counts the matches, not the page
        $this->getJson('/api/admin/users?search=teacher&limit=1')->assertOk()->assertHeader('X-Total-Count', '2')->assertJsonCount(1);
        // the two pages hold both, whichever order the collation gives "Wow " and "Wow!" (SQLite vs MySQL)
        $this->assertEqualsCanonicalizing(['Wow Teacher', 'Wow! Teacher'],
            [...$names('search=teacher&limit=1'), ...$names('search=teacher&skip=1&limit=1')]);
    }

    public function test_only_admins_coordinators_and_hods_use_the_users_screen(): void
    {
        $target = User::factory()->role('teacher')->create();

        foreach (['teacher', 'student'] as $role) {
            $this->asRole($role, ['department_id' => $this->se->id]);
            $this->getJson('/api/admin/users')->assertForbidden();
            $this->putJson("/api/admin/users/{$target->id}", ['role' => 'admin'])->assertForbidden();
        }
        // R23 (web_hod.docx): the HOD uses it for their department's coordinator only
        // (CoordinatorManagementTest). A teacher of no department isn't theirs to see.
        $this->asRole('hod', ['department_id' => $this->se->id]);
        $this->getJson('/api/admin/users')->assertOk();
        $this->putJson("/api/admin/users/{$target->id}", ['role' => 'coordinator'])->assertNotFound();
        $this->assertSame('teacher', $target->fresh()->role);
        $this->app['auth']->forgetGuards();
        $this->flushHeaders();
        $this->getJson('/api/admin/users')->assertUnauthorized();
    }

    // ------------------------------------------------------------ link a teacher record

    public function test_admin_links_a_signed_up_teacher_to_their_teacher_record(): void
    {
        $user = User::factory()->role('teacher')->create(['department_id' => $this->se->id]);
        $record = Teacher::factory()->create(['name' => 'Dr. Ali', 'department_id' => $this->se->id]);
        $this->asUser($this->admin);

        $this->putJson("/api/admin/users/{$user->id}", ['teacher_id' => $record->id])->assertOk()
            ->assertJsonPath('teacher_id', $record->id);
        $this->assertSame($user->id, $record->fresh()->user_id);

        // /api/auth/me now gives the teacher_id the timetable uses for "my classes"
        $this->asUser($user);
        $this->getJson('/api/auth/me')->assertOk()->assertJsonPath('teacher_id', $record->id);
    }

    public function test_relinking_moves_the_account_and_null_unlinks(): void
    {
        $user = User::factory()->role('teacher')->create();
        [$first, $second] = Teacher::factory()->count(2)->create()->all();
        $this->asUser($this->admin);

        $this->putJson("/api/admin/users/{$user->id}", ['teacher_id' => $first->id])->assertOk();
        $this->putJson("/api/admin/users/{$user->id}", ['teacher_id' => $second->id])->assertOk()->assertJsonPath('teacher_id', $second->id);
        $this->assertNull($first->fresh()->user_id);   // one account, one record

        $this->putJson("/api/admin/users/{$user->id}", ['teacher_id' => null])->assertOk()->assertJsonPath('teacher_id', null);
        $this->assertNull($second->fresh()->user_id);
    }

    public function test_a_teacher_record_belongs_to_one_account(): void
    {
        $owner = User::factory()->role('teacher')->create();
        $other = User::factory()->role('teacher')->create();
        $record = Teacher::factory()->create(['user_id' => $owner->id]);
        $this->asUser($this->admin);

        $this->putJson("/api/admin/users/{$other->id}", ['teacher_id' => $record->id])->assertStatus(409)
            ->assertExactJson(['detail' => 'That teacher record is already linked to another account']);
        $this->putJson("/api/admin/users/{$owner->id}", ['teacher_id' => $record->id])->assertOk();   // same link again: fine
        $this->putJson("/api/admin/users/{$other->id}", ['teacher_id' => 999])->assertStatus(400)->assertExactJson(['detail' => 'Teacher not found']);
    }

    public function test_students_cannot_be_linked_or_promoted(): void
    {
        $student = User::factory()->role('student')->create();
        $record = Teacher::factory()->create();
        $this->asUser($this->admin);

        $this->putJson("/api/admin/users/{$student->id}", ['teacher_id' => $record->id])->assertStatus(400)
            ->assertExactJson(['detail' => 'Only staff accounts can be linked to a teacher record']);
        $this->putJson("/api/admin/users/{$student->id}", ['role' => 'admin'])->assertStatus(400);
        $this->assertSame('student', $student->fresh()->role);
        $this->assertNull($record->fresh()->user_id);
    }

    // ------------------------------------------------------------ roles and departments

    public function test_admin_makes_a_teacher_hod_of_a_department(): void
    {
        $user = User::factory()->role('teacher')->create();
        $this->asUser($this->admin);

        $this->putJson("/api/admin/users/{$user->id}", ['role' => 'hod'])->assertStatus(400)
            ->assertExactJson(['detail' => 'department_id is required when role is hod']);
        $this->putJson("/api/admin/users/{$user->id}", ['role' => 'hod', 'department_id' => $this->se->id])->assertOk()
            ->assertJsonPath('role', 'hod')->assertJsonPath('department_id', $this->se->id);
        $this->putJson("/api/admin/users/{$user->id}", ['department_id' => null])->assertStatus(400);   // a HOD keeps one
        $this->putJson("/api/admin/users/{$user->id}", ['department_id' => 999])->assertStatus(400)->assertExactJson(['detail' => 'Department not found']);
        $this->putJson("/api/admin/users/{$user->id}", ['role' => 'student'])->assertStatus(400);
        // admins come from admin:create only, never from this screen
        $this->putJson("/api/admin/users/{$user->id}", ['role' => 'admin'])->assertStatus(400)
            ->assertExactJson(['detail' => 'role must be one of: teacher, hod, coordinator']);
        $this->putJson("/api/admin/users/{$user->id}", ['role' => 'coordinator'])->assertOk()->assertJsonPath('role', 'coordinator');
        $this->assertSame('coordinator', $user->fresh()->role);
    }

    public function test_nobody_changes_their_own_role(): void
    {
        $this->asUser($this->admin);

        $this->putJson("/api/admin/users/{$this->admin->id}", ['role' => 'teacher'])->assertStatus(400)
            ->assertExactJson(['detail' => "You can't change your own role"]);
        $this->putJson("/api/admin/users/{$this->admin->id}", ['role' => 'admin'])->assertOk();   // no change: fine
        $this->putJson("/api/admin/users/{$this->admin->id}", ['department_id' => $this->cs->id])->assertOk();
    }

    public function test_promotion_takes_effect_on_the_next_request(): void
    {
        $user = User::factory()->role('teacher')->create(['department_id' => $this->se->id]);
        $token = $this->tokenFor($user);
        $this->asUser($this->admin)->putJson("/api/admin/users/{$user->id}", ['role' => 'coordinator'])->assertOk();

        // The role comes from the database, not the token: the old token now opens the users screen.
        $this->app['auth']->forgetGuards();
        $this->withToken($token)->getJson('/api/admin/users')->assertOk();
    }

    public function test_demotion_takes_effect_on_the_next_request(): void
    {
        $other = User::factory()->role('coordinator')->create(['department_id' => $this->se->id]);
        $token = $this->tokenFor($other);
        $this->asUser($this->admin)->putJson("/api/admin/users/{$other->id}", ['role' => 'teacher'])->assertOk()
            ->assertJsonPath('role', 'teacher');

        $this->app['auth']->forgetGuards();
        $this->withToken($token)->getJson('/api/admin/users')->assertForbidden();
    }

    public function test_a_refused_link_rolls_back_the_role_change_sent_with_it(): void
    {
        $user = User::factory()->role('teacher')->create();
        $record = Teacher::factory()->create(['user_id' => User::factory()->role('teacher')->create()->id]);
        $this->asUser($this->admin);

        $this->putJson("/api/admin/users/{$user->id}", ['role' => 'hod', 'department_id' => $this->se->id, 'teacher_id' => $record->id])
            ->assertStatus(409);
        $this->assertSame('teacher', $user->fresh()->role);
    }

    public function test_role_changes_are_logged(): void
    {
        $user = User::factory()->role('teacher')->create();
        Log::spy();
        $this->asUser($this->admin)->putJson("/api/admin/users/{$user->id}", ['role' => 'hod', 'department_id' => $this->se->id])->assertOk();

        Log::shouldHaveReceived('info')->once()->with('Role changed',
            ['user_id' => $user->id, 'from' => 'teacher', 'to' => 'hod', 'by' => $this->admin->id]);
    }

    public function test_a_students_department_follows_their_section(): void
    {
        $section = Section::factory()->create(['department_id' => $this->se->id]);
        $student = User::factory()->role('student')->create(['department_id' => $this->se->id, 'section_id' => $section->id]);
        $this->asUser($this->admin);

        foreach ([$this->cs->id, null] as $dept) {
            $this->putJson("/api/admin/users/{$student->id}", ['department_id' => $dept])->assertStatus(400)
                ->assertExactJson(['detail' => "A student's department must match their section's department"]);
        }
        $this->putJson("/api/admin/users/{$student->id}", ['department_id' => $this->se->id])->assertOk();
        $this->assertSame($this->se->id, $student->fresh()->department_id);
    }

    public function test_admin_creates_and_renames_only_with_a_real_name(): void
    {
        $this->asUser($this->admin);
        $body = ['identifier' => 'tr-new', 'password' => 'long-enough-1', 'role' => 'teacher', 'department_id' => $this->se->id];

        $this->postJson('/api/auth/users', [...$body, 'name' => '-1'])->assertStatus(422)
            ->assertJsonPath('detail.0.msg', PersonName::MESSAGE);
        $id = $this->postJson('/api/auth/users', [...$body, 'name' => 'Ms. Hina'])->assertCreated()->json('id');

        $this->putJson("/api/admin/users/$id", ['name' => '7'])->assertStatus(422);
        $this->putJson("/api/admin/users/$id", ['name' => 'Ms. Hina Malik'])->assertOk()->assertJsonPath('name', 'Ms. Hina Malik');
    }

    public function test_update_errors(): void
    {
        $this->asUser($this->admin);

        $this->putJson('/api/admin/users/999', ['role' => 'admin'])->assertNotFound()->assertExactJson(['detail' => 'User not found']);
        $this->putJson("/api/admin/users/{$this->admin->id}", ['teacher_id' => ''])->assertStatus(422);
    }

    // ------------------------------------------------------------ sections and teachers

    public function test_sections_list_for_any_user(): void
    {
        $b = Section::factory()->create(['name' => 'BSSE-5B', 'department_id' => $this->se->id, 'student_count' => 38]);
        $a = Section::factory()->create(['name' => 'BSSE-5A', 'department_id' => $this->se->id, 'student_count' => 45]);
        Section::factory()->create(['name' => 'BSCS-3A', 'department_id' => $this->cs->id]);
        $this->asRole('student');

        $this->assertSame(['BSCS-3A', 'BSSE-5A', 'BSSE-5B'], array_column($this->getJson('/api/sections')->assertOk()->json(), 'name'));
        $this->getJson("/api/sections?department_id={$this->se->id}")->assertExactJson([
            ['id' => $a->id, 'name' => 'BSSE-5A', 'department_id' => $this->se->id, 'student_count' => 45],
            ['id' => $b->id, 'name' => 'BSSE-5B', 'department_id' => $this->se->id, 'student_count' => 38],
        ]);
    }

    public function test_teachers_list_for_any_user(): void
    {
        $user = User::factory()->role('teacher')->create();
        $linked = Teacher::factory()->create(['name' => 'Dr. Ali', 'department_id' => $this->se->id, 'user_id' => $user->id]);
        $free = Teacher::factory()->create(['name' => 'Mr. Bilal', 'department_id' => $this->se->id]);
        Teacher::factory()->create(['name' => 'Ms. Hina', 'department_id' => $this->cs->id]);
        $this->asRole('student');

        $this->assertSame(['Dr. Ali', 'Mr. Bilal', 'Ms. Hina'], array_column($this->getJson('/api/teachers')->assertOk()->json(), 'name'));
        // who is linked to which account is the admin's business: no user_id, ?unlinked ignored
        $this->getJson("/api/teachers?department_id={$this->se->id}")->assertExactJson([
            ['id' => $linked->id, 'name' => 'Dr. Ali', 'department_id' => $this->se->id],
            ['id' => $free->id, 'name' => 'Mr. Bilal', 'department_id' => $this->se->id],
        ]);
        $this->assertCount(3, $this->getJson('/api/teachers?unlinked=true')->json());

        $this->asUser($this->admin);
        $this->getJson("/api/teachers?department_id={$this->se->id}")->assertExactJson([
            ['id' => $linked->id, 'name' => 'Dr. Ali', 'department_id' => $this->se->id, 'user_id' => $user->id],
            ['id' => $free->id, 'name' => 'Mr. Bilal', 'department_id' => $this->se->id, 'user_id' => null],
        ]);
        $this->assertSame(['Mr. Bilal', 'Ms. Hina'], array_column($this->getJson('/api/teachers?unlinked=true')->json(), 'name'));
    }

    public function test_sections_and_teachers_need_a_login(): void
    {
        $this->getJson('/api/sections')->assertUnauthorized();
        $this->getJson('/api/teachers')->assertUnauthorized();
    }

    public function test_admin_sets_a_new_password_for_an_account_without_email(): void
    {
        Log::spy();
        $student = User::factory()->role('student')->create(['identifier' => 'se-9244330', 'email' => null]);
        $oldToken = $this->tokenFor($student);

        $this->asUser($this->admin);
        $this->putJson("/api/admin/users/{$student->id}", ['password' => 'short'])->assertStatus(422);
        $this->putJson("/api/admin/users/{$student->id}", ['password' => 'new-password-1'])->assertOk()
            ->assertJsonMissingPath('password')->assertJsonMissingPath('password_hash');

        $this->postJson('/api/auth/login', ['identifier' => 'se-9244330', 'password' => 'new-password-1'])->assertOk();
        $this->withToken($oldToken)->getJson('/api/auth/me')->assertUnauthorized();   // old sessions end
        Log::shouldHaveReceived('info')->withArgs(fn ($msg, $ctx = []) => $msg === 'Password set by admin'
            && $ctx === ['user_id' => $student->id, 'by' => $this->admin->id])->once();

        $this->asRole('hod', ['department_id' => $this->se->id]);
        // a student is not an account a HOD manages: 404, as for any account out of reach (#32, Amna's c5c9193)
        $this->putJson("/api/admin/users/{$student->id}", ['password' => 'new-password-2'])->assertNotFound();
    }

    public function test_admin_cannot_set_the_password_of_an_account_with_email_or_of_an_admin(): void
    {
        $withEmail = User::factory()->role('teacher')->create(['email' => 'ali.khan@numl.edu.pk']);
        $otherAdmin = User::factory()->role('admin')->create(['email' => null]);
        $this->asUser($this->admin);

        $this->putJson("/api/admin/users/{$withEmail->id}", ['password' => 'new-password-1'])->assertStatus(400)
            ->assertExactJson(['detail' => 'This account has an email: its owner uses Forgot password']);
        foreach ([$otherAdmin, $this->admin] as $admin) {
            $this->putJson("/api/admin/users/{$admin->id}", ['password' => 'new-password-1'])->assertStatus(400)
                ->assertExactJson(['detail' => "An admin's password can't be set here"]);
        }
        // an admin with an email gets the admin message, not the email one (the contract's wording)
        $adminWithEmail = User::factory()->role('admin')->create(['email' => 'someone@example.com']);
        $this->putJson("/api/admin/users/{$adminWithEmail->id}", ['password' => 'new-password-1'])->assertStatus(400)
            ->assertExactJson(['detail' => "An admin's password can't be set here"]);
        // and an admin can't be demoted here at all (admin:create makes and keeps admins)
        $this->putJson("/api/admin/users/{$otherAdmin->id}", ['role' => 'teacher', 'password' => 'new-password-1'])
            ->assertStatus(400)->assertExactJson(['detail' => 'Only teacher, HOD and coordinator accounts can change role']);
        $this->assertSame('admin', $otherAdmin->fresh()->role);   // the role change rolled back too

        foreach ([$withEmail, $otherAdmin] as $user) {
            $this->assertSame($user->password_hash, $user->fresh()->password_hash);   // unchanged
        }
    }

    public function test_admin_corrects_or_frees_a_students_roll_number(): void
    {
        $squatter = User::factory()->role('student')->create(['roll_number' => 'se-9244330']);
        $other = User::factory()->role('student')->create(['roll_number' => 'se-1111111']);
        $this->asUser($this->admin);

        // freed: the real owner can now sign up with it
        $this->putJson("/api/admin/users/{$squatter->id}", ['roll_number' => null])->assertOk()->assertJsonPath('roll_number', null);
        // corrected, saved the way signup saves it
        $this->putJson("/api/admin/users/{$squatter->id}", ['roll_number' => ' SE-7777777 '])->assertOk()
            ->assertJsonPath('roll_number', 'se-7777777');

        $this->putJson("/api/admin/users/{$squatter->id}", ['roll_number' => 'SE-1111111'])->assertStatus(409)
            ->assertExactJson(['detail' => 'That roll number belongs to another account']);
        $roster = User::factory()->role('student')->create(['identifier' => 'se-2222222', 'roll_number' => null]);
        $this->putJson("/api/admin/users/{$squatter->id}", ['roll_number' => 'se-2222222'])->assertStatus(409);
        $this->putJson("/api/admin/users/{$squatter->id}", ['roll_number' => '7777777'])->assertStatus(400);
        // an empty form field is not "free it": only null is (empty strings are not turned into null)
        $this->putJson("/api/admin/users/{$squatter->id}", ['roll_number' => ''])->assertStatus(400);
        $teacher = User::factory()->role('teacher')->create();
        $this->putJson("/api/admin/users/{$teacher->id}", ['roll_number' => 'se-3333333'])->assertStatus(400)
            ->assertExactJson(['detail' => 'Only student accounts have a roll number']);

        $this->assertSame('se-7777777', $squatter->fresh()->roll_number);
        $this->assertSame(['se-1111111', null], [$other->fresh()->roll_number, $roster->fresh()->roll_number]);
    }
}
