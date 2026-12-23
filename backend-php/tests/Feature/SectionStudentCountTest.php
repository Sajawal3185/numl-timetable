<?php

namespace Tests\Feature;

use App\Models\Course;
use App\Models\Department;
use App\Models\Room;
use App\Models\Section;
use App\Models\Teacher;
use App\Support\Roles;
use Illuminate\Testing\TestResponse;
use Tests\TestCase;

/**
 * A section's student count, set by hand (PUT /api/sections/{id}), and the
 * makeup finder saying why it can't search instead of "(None)" or "0 slots".
 * Sections made by a timetable upload have no count, and its rooms no capacity
 * (6 Dec on staging: every makeup search failed).
 */
class SectionStudentCountTest extends TestCase
{
    private Department $se;

    private Department $cs;

    private Section $section;

    private Teacher $teacher;

    private Course $lecture;

    protected function setUp(): void
    {
        parent::setUp();
        $this->se = Department::factory()->create(['code' => 'SE']);
        $this->cs = Department::factory()->create(['code' => 'CS']);
        $this->section = Section::factory()->create(['name' => 'BSSE - B34 VI-A-Mor', 'department_id' => $this->se->id, 'student_count' => null]);
        $this->teacher = Teacher::factory()->create(['department_id' => $this->se->id]);
        $this->lecture = Course::factory()->create(['code' => 'UXDLAB', 'department_id' => $this->se->id, 'is_lab' => false]);
    }

    public function test_the_departments_coordinator_sets_the_student_count(): void
    {
        $this->asRole('coordinator', ['department_id' => $this->se->id]);

        $this->putJson("/api/sections/{$this->section->id}", ['student_count' => 42])->assertOk()
            ->assertExactJson(['id' => $this->section->id, 'name' => 'BSSE - B34 VI-A-Mor', 'department_id' => $this->se->id, 'student_count' => 42]);
        $this->assertSame(42, $this->section->fresh()->student_count);
        $this->getJson("/api/sections?department_id={$this->se->id}")->assertJsonPath('0.student_count', 42);
        $this->putJson("/api/sections/{$this->section->id}", ['student_count' => 61])->assertStatus(422);   // 60 students at most
        $this->putJson("/api/sections/{$this->section->id}", ['student_count' => 60])->assertOk();
        $this->putJson("/api/sections/{$this->section->id}", ['student_count' => 42])->assertOk();
    }

    public function test_only_the_department_or_an_admin(): void
    {
        $this->asRole('coordinator', ['department_id' => $this->cs->id]);
        $this->putJson("/api/sections/{$this->section->id}", ['student_count' => 42])->assertForbidden()
            ->assertExactJson(['detail' => "You can only change your own department's sections"]);
        foreach (['teacher', 'student'] as $role) {
            $this->asRole($role, ['department_id' => $this->se->id]);
            $this->putJson("/api/sections/{$this->section->id}", ['student_count' => 42])->assertForbidden();
        }
        $this->assertNull($this->section->fresh()->student_count);

        $this->asRole('hod', ['department_id' => $this->se->id]);   // Q7 (web_hod.docx): no sections for the HOD
        $this->putJson("/api/sections/{$this->section->id}", ['student_count' => 40])->assertForbidden()->assertExactJson(['detail' => Roles::DENIED]);
        $this->assertNull($this->section->fresh()->student_count);
        $this->asRole('coordinator', ['department_id' => $this->se->id]);
        $this->putJson("/api/sections/{$this->section->id}", ['student_count' => 40])->assertOk();
        $this->asRole('admin');
        $this->putJson("/api/sections/{$this->section->id}", ['student_count' => 41])->assertOk();
        $this->assertSame(41, $this->section->fresh()->student_count);
    }

    public function test_bad_counts_are_refused(): void
    {
        $this->asRole('coordinator', ['department_id' => $this->se->id]);

        foreach ([0, -5, 1001, '', null, 'many', 4.5] as $bad) {
            $this->putJson("/api/sections/{$this->section->id}", ['student_count' => $bad])->assertStatus(422);
        }
        $this->putJson("/api/sections/{$this->section->id}", [])->assertStatus(422);
        $this->putJson('/api/sections/99999', ['student_count' => 40])->assertNotFound()->assertExactJson(['detail' => 'Section not found']);
        $this->assertNull($this->section->fresh()->student_count);
    }

    public function test_the_makeup_finder_says_what_is_missing(): void
    {
        $this->asRole('admin');

        // 1. no student count: names the section and where to set it
        $this->findSlots()->assertStatus(422)->assertExactJson(['detail' => 'BSSE - B34 VI-A-Mor has no student count yet, so no room can be '
            .'checked for size. Set it on the Department page (Sections), or upload a sections list with a students column.']);

        // 2. a count, but no room of the right kind at all
        $this->section->update(['student_count' => 45]);
        Room::factory()->create(['name' => 'Lab-9', 'capacity' => 50, 'room_type' => 'lab', 'department_id' => $this->se->id]);
        $this->findSlots()->assertStatus(422)->assertJsonPath('detail',
            "UXDLAB needs a lecture room, and there is none that BSSE - B34 VI-A-Mor's department can use. Add one on the Department page (Rooms).");

        // 3. rooms, but none with a capacity (a timetable upload makes them like that)
        Room::factory()->count(2)->create(['capacity' => null, 'department_id' => $this->se->id]);
        Room::factory()->create(['capacity' => 80, 'department_id' => $this->cs->id]);   // CS's: not usable by SE
        $this->findSlots()->assertStatus(422)->assertJsonPath('detail',
            "None of the 2 lecture rooms BSSE - B34 VI-A-Mor's department can use has a capacity yet. Set their seats on the Department page (Rooms).");

        // 4. rooms with seats, but all too small
        $small = Room::factory()->create(['name' => 'R-30', 'capacity' => 30, 'department_id' => null]);
        $this->findSlots()->assertStatus(422)->assertJsonPath('detail',
            "No lecture room that BSSE - B34 VI-A-Mor's department can use has 45 seats or more (the section's student count). Check the student count, or add a bigger room.");

        // 5. the count set from the page: the finder works
        $this->putJson("/api/sections/{$this->section->id}", ['student_count' => 28])->assertOk();
        $slots = $this->findSlots()->assertOk()->json();
        $this->assertNotEmpty($slots);
        $this->assertSame('R-30', $slots[0]['recommended_room']['room_name']);
        $this->assertSame($small->id, $slots[0]['recommended_room']['room_id']);
    }

    private function findSlots(): TestResponse
    {
        return $this->postJson('/api/makeup/find-slots', ['section_id' => $this->section->id, 'teacher_id' => $this->teacher->id,
            'course_id' => $this->lecture->id, 'duration_minutes' => 90, 'days' => ['Tuesday']]);
    }
}
