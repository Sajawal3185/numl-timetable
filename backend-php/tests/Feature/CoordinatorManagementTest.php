<?php

namespace Tests\Feature;

use App\Models\Department;
use App\Models\Teacher;
use App\Models\TimetableEntry;
use App\Models\User;
use App\Support\Roles;
use Tests\TestCase;

/**
 * Coordinator management (web_hod.docx, "ROLE ASSIGNMENT"; decided 18 Dec):
 *   R23  the HOD makes a teacher of their department coordinator
 *   R24  the HOD removes the coordinator (back to teacher)
 *   R25  ...and nothing else: no other department, no HOD or admin role, no
 *        other field
 *   R26  a removed coordinator's very next request is a teacher's (same token)
 *   R27  a new coordinator's very next request is a coordinator's (same token)
 *   R28/Q8  a coordinator changes no role at all: not the HOD's, and no hand-over
 * One coordinator per department (Q1) stays: a second one is a 409 naming the first.
 */
class CoordinatorManagementTest extends TestCase
{
    private Department $se;

    private Department $cs;

    private User $hod;

    private User $coordinator;

    private User $ali;

    protected function setUp(): void
    {
        parent::setUp();

        $this->se = Department::factory()->create(['code' => 'SE', 'name' => 'Software Engineering']);
        $this->cs = Department::factory()->create(['code' => 'CS', 'name' => 'Computer Science']);
        $this->hod = User::factory()->hod()->create(['name' => 'Ms. Sara Khan', 'department_id' => $this->se->id]);
        $this->coordinator = User::factory()->coordinator()->create(['name' => 'Mr. Kamran Shah', 'department_id' => $this->se->id]);
        $this->ali = User::factory()->teacher()->create(['name' => 'Dr. Ali', 'department_id' => $this->se->id]);
    }

    private function putRole(User $who, User $target, array $body)
    {
        return $this->asUser($who)->putJson("/api/admin/users/{$target->id}", $body);
    }

    // ---------------------------------------------------------------- R23, R24

    public function test_hod_removes_the_coordinator_and_appoints_a_teacher(): void
    {
        // one coordinator per department (Q1): the new one waits until the old one is removed
        $this->putRole($this->hod, $this->ali, ['role' => Roles::COORDINATOR])->assertStatus(409)
            ->assertExactJson(['detail' => 'SE already has a coordinator (Mr. Kamran Shah). Change them back to teacher first.']);
        $this->assertSame(Roles::TEACHER, $this->ali->fresh()->role);

        $this->putRole($this->hod, $this->coordinator, ['role' => Roles::TEACHER])->assertOk()->assertJsonPath('role', Roles::TEACHER);
        $this->putRole($this->hod, $this->ali, ['role' => Roles::COORDINATOR])->assertOk()->assertJsonPath('role', Roles::COORDINATOR);

        $this->assertSame([Roles::TEACHER, Roles::COORDINATOR, Roles::HOD],
            [$this->coordinator->fresh()->role, $this->ali->fresh()->role, $this->hod->fresh()->role]);
    }

    public function test_hod_lists_their_departments_teachers_and_coordinator_only(): void
    {
        User::factory()->teacher()->create(['name' => 'Dr. Usman', 'department_id' => $this->cs->id]);
        User::factory()->student()->create(['name' => 'Ali Hassan', 'department_id' => $this->se->id]);
        $this->asUser($this->hod);

        $names = fn (string $q = '') => array_column($this->getJson("/api/admin/users$q")->assertOk()->json(), 'name');
        $this->assertSame(['Dr. Ali', 'Mr. Kamran Shah'], $names());   // not themselves, not CS, not students
        $this->assertSame([], $names("?department_id={$this->cs->id}"));   // filters only narrow it
        $this->assertSame([], $names('?role=student'));
    }

    // ---------------------------------------------------------------- R25

    public function test_hod_changes_nothing_outside_teacher_and_coordinator_of_their_department(): void
    {
        $usman = User::factory()->teacher()->create(['department_id' => $this->cs->id]);
        $csCoordinator = User::factory()->coordinator()->create(['department_id' => $this->cs->id]);
        $student = User::factory()->student()->create(['department_id' => $this->se->id]);
        $admin = User::factory()->admin()->create();
        $otherHod = User::factory()->hod()->create(['department_id' => $this->cs->id]);

        // other departments, students, admins, HODs: as if they weren't there
        foreach ([$usman, $csCoordinator, $student, $admin, $otherHod] as $target) {
            $this->putRole($this->hod, $target, ['role' => Roles::TEACHER])->assertNotFound()
                ->assertExactJson(['detail' => 'User not found']);
        }
        // A disallowed field must not reveal whether an inaccessible account exists.
        $this->putRole($this->hod, $usman, ['department_id' => $this->cs->id])
            ->assertNotFound();

$this->asUser($this->hod)
    ->putJson('/api/admin/users/999999', ['department_id' => $this->cs->id])
    ->assertNotFound();

        // their own role: never
        $this->putRole($this->hod, $this->hod, ['role' => Roles::TEACHER])->assertNotFound();
        // only teacher <-> coordinator: not HOD, not admin, not student
        foreach ([Roles::HOD, Roles::ADMIN, Roles::STUDENT] as $role) {
            $this->putRole($this->hod, $this->ali, ['role' => $role])->assertForbidden()
                ->assertExactJson(['detail' => 'A HOD can only make a teacher coordinator, or a coordinator teacher']);
        }
        // only the role: name, teacher record, department, password are not the HOD's
        $record = Teacher::factory()->create(['department_id' => $this->se->id]);
        foreach ([['name' => 'Dr. Ali Raza'], ['teacher_id' => $record->id], ['department_id' => $this->cs->id],
            ['password' => 'new-password-1'], ['role' => Roles::TEACHER, 'name' => 'X Y']] as $body) {
            $this->putRole($this->hod, $this->coordinator, $body)->assertForbidden()
                ->assertExactJson(['detail' => 'A HOD can change only role']);
        }

        $this->assertSame([Roles::TEACHER, Roles::COORDINATOR, Roles::STUDENT, Roles::ADMIN, Roles::HOD, 'Dr. Ali', Roles::COORDINATOR],
            [$usman->fresh()->role, $csCoordinator->fresh()->role, $student->fresh()->role, $admin->fresh()->role,
                $otherHod->fresh()->role, $this->ali->fresh()->name, $this->coordinator->fresh()->role]);
        $this->assertNull($record->fresh()->user_id);
    }

    public function test_teachers_and_students_have_no_users_screen(): void
    {
        foreach ([Roles::TEACHER, Roles::STUDENT] as $role) {
            $this->asRole($role, ['department_id' => $this->se->id]);
            $this->getJson('/api/admin/users')->assertForbidden()->assertExactJson(['detail' => Roles::DENIED]);
            $this->putJson("/api/admin/users/{$this->ali->id}", ['role' => Roles::COORDINATOR])->assertForbidden();
        }
        $this->assertSame(Roles::TEACHER, $this->ali->fresh()->role);
    }

    // ---------------------------------------------------------------- R26, R27

    public function test_a_removed_coordinators_next_request_is_a_teachers(): void
    {
        $token = $this->tokenFor($this->coordinator);   // issued while still coordinator
        $entry = TimetableEntry::factory()->create();
        $entry->section->update(['department_id' => $this->se->id]);
        $this->withToken($token)->getJson('/api/admin/users')->assertOk();

        $this->putRole($this->hod, $this->coordinator, ['role' => Roles::TEACHER])->assertOk();

        // the same token, the very next request: the role is read from the database
        $this->app['auth']->forgetGuards();
        $this->withToken($token)->getJson('/api/auth/me')->assertOk()->assertJsonPath('role', Roles::TEACHER);
        $this->withToken($token)->getJson('/api/admin/users')->assertForbidden();
        $this->withToken($token)->putJson("/api/timetable/{$entry->id}", ['day_of_week' => 'Friday'])->assertForbidden();
    }

    public function test_a_new_coordinators_next_request_is_a_coordinators(): void
    {
        $token = $this->tokenFor($this->ali);   // issued while a teacher
        $this->withToken($token)->getJson('/api/admin/users')->assertForbidden();

        $this->putRole($this->hod, $this->coordinator, ['role' => Roles::TEACHER])->assertOk();
        $this->putRole($this->hod, $this->ali, ['role' => Roles::COORDINATOR])->assertOk();

        $this->app['auth']->forgetGuards();
        $this->withToken($token)->getJson('/api/auth/me')->assertOk()->assertJsonPath('role', Roles::COORDINATOR);
        $this->withToken($token)->getJson('/api/admin/users')->assertOk();
    }

    // ---------------------------------------------------------------- Q8

    public function test_a_coordinator_changes_no_role(): void
    {
        $sara = User::factory()->teacher()->create(['name' => 'Ms. Sara', 'department_id' => $this->se->id]);
        $refused = ['detail' => 'A coordinator can change only name and teacher_id'];

        // not the HOD's role, not a teacher to HOD, and no hand-over to another teacher
        $this->putRole($this->coordinator, $this->hod, ['role' => Roles::TEACHER])->assertForbidden()->assertExactJson($refused);
        $this->putRole($this->coordinator, $sara, ['role' => Roles::HOD])->assertForbidden()->assertExactJson($refused);
        $this->putRole($this->coordinator, $this->ali, ['role' => Roles::COORDINATOR])->assertForbidden()->assertExactJson($refused);

        $this->assertSame([Roles::HOD, Roles::TEACHER, Roles::TEACHER, Roles::COORDINATOR],
            [$this->hod->fresh()->role, $sara->fresh()->role, $this->ali->fresh()->role, $this->coordinator->fresh()->role]);
        // the harmless parts stay: a name
        $this->putRole($this->coordinator, $this->ali, ['name' => 'Dr. Ali Raza'])->assertOk()->assertJsonPath('name', 'Dr. Ali Raza');
    }

    public function test_an_admin_still_sets_any_department_staff_role(): void
    {
        $admin = User::factory()->admin()->create();
        $this->putRole($admin, $this->hod, ['role' => Roles::TEACHER])->assertOk();
        $this->putRole($admin, $this->ali, ['role' => Roles::HOD])->assertOk()->assertJsonPath('role', Roles::HOD);
    }
}
