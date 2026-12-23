<?php

namespace Tests\Feature;

use App\Models\Department;
use App\Models\Section;
use App\Models\User;
use Tests\TestCase;

/**
 * A student's section after signup: PUT /api/auth/me/section (the student) and
 * section_id in PUT /api/admin/users/{id} (an admin). The section picked at signup
 * may be wrong, or a demo one that the department's real timetable replaced.
 */
class StudentSectionTest extends TestCase
{
    private Department $se;

    private Department $cs;

    private Section $demo;

    private Section $real;

    private Section $other;

    private User $student;

    protected function setUp(): void
    {
        parent::setUp();

        $this->se = Department::factory()->create(['code' => 'SE', 'name' => 'Software Engineering']);
        $this->cs = Department::factory()->create(['code' => 'CS', 'name' => 'Computer Science']);
        $this->demo = Section::factory()->create(['name' => 'BSSE-5A', 'department_id' => $this->se->id]);
        $this->real = Section::factory()->create(['name' => 'BSSE - B34 VI-A-Mor', 'department_id' => $this->se->id]);
        $this->other = Section::factory()->create(['name' => 'BSCS 44 - VI A', 'department_id' => $this->cs->id]);
        $this->student = User::factory()->student()->create(['department_id' => $this->se->id, 'section_id' => $this->demo->id]);
    }

    public function test_a_student_changes_their_section_and_me_shows_it(): void
    {
        $this->asUser($this->student);

        $this->putJson('/api/auth/me/section', ['section_id' => $this->real->id])->assertOk()
            ->assertJsonPath('section_id', $this->real->id)->assertJsonPath('department_id', $this->se->id)
            ->assertJsonPath('id', $this->student->id);
        $this->getJson('/api/auth/me')->assertJsonPath('section_id', $this->real->id);
    }

    public function test_another_departments_section_moves_the_student_there(): void
    {
        $this->asUser($this->student);

        $this->putJson('/api/auth/me/section', ['section_id' => $this->other->id])->assertOk()
            ->assertJsonPath('department_id', $this->cs->id);
        $this->assertSame([$this->other->id, $this->cs->id], [$this->student->fresh()->section_id, $this->student->fresh()->department_id]);
    }

    public function test_bad_requests_change_nothing(): void
    {
        $this->asUser($this->student);

        $this->putJson('/api/auth/me/section', ['section_id' => 99999])->assertStatus(422)
            ->assertExactJson(['detail' => 'That section no longer exists. Reload and choose again.']);
        foreach ([[], ['section_id' => null], ['section_id' => ''], ['section_id' => 'abc']] as $body) {
            $this->putJson('/api/auth/me/section', $body)->assertStatus(422);
        }
        $this->assertSame($this->demo->id, $this->student->fresh()->section_id);
    }

    public function test_only_a_student_can_and_only_for_themselves(): void
    {
        $this->putJson('/api/auth/me/section', ['section_id' => $this->real->id])->assertUnauthorized();
        foreach (['teacher', 'hod', 'coordinator', 'admin'] as $role) {
            $this->asUser(User::factory()->role($role)->create(['department_id' => $role === 'admin' ? null : $this->se->id]));
            $this->putJson('/api/auth/me/section', ['section_id' => $this->real->id])->assertForbidden();
        }
        $this->assertSame($this->demo->id, $this->student->fresh()->section_id);
    }

    public function test_an_admin_sets_or_clears_a_students_section(): void
    {
        $this->asUser(User::factory()->role('admin')->create());

        $this->putJson("/api/admin/users/{$this->student->id}", ['section_id' => $this->other->id])->assertOk()
            ->assertJsonPath('section_id', $this->other->id)->assertJsonPath('department_id', $this->cs->id);
        // a department sent with it is checked against the new section
        $this->putJson("/api/admin/users/{$this->student->id}", ['section_id' => $this->real->id, 'department_id' => $this->se->id])->assertOk();
        $this->putJson("/api/admin/users/{$this->student->id}", ['section_id' => $this->other->id, 'department_id' => $this->se->id])
            ->assertStatus(400)->assertExactJson(['detail' => "A student's department must match their section's department"]);
        $this->assertSame($this->real->id, $this->student->fresh()->section_id, 'the refused request changed nothing');

        $this->putJson("/api/admin/users/{$this->student->id}", ['section_id' => null])->assertOk()->assertJsonPath('section_id', null);
        $this->putJson("/api/admin/users/{$this->student->id}", ['section_id' => 99999])->assertStatus(400)
            ->assertExactJson(['detail' => 'Section not found']);

        $teacher = User::factory()->role('teacher')->create(['department_id' => $this->se->id]);
        $this->putJson("/api/admin/users/{$teacher->id}", ['section_id' => $this->real->id])->assertStatus(400)
            ->assertExactJson(['detail' => 'Only a student has a section']);
    }

    public function test_a_coordinator_cannot_set_a_section(): void
    {
        $this->asUser(User::factory()->role('coordinator')->create(['department_id' => $this->se->id]));

        // a student is out of a coordinator's reach: 404, as for any account they can't manage (#32)
        $this->putJson("/api/admin/users/{$this->student->id}", ['section_id' => $this->real->id])->assertNotFound();
        $this->assertSame($this->demo->id, $this->student->fresh()->section_id);
    }
}
