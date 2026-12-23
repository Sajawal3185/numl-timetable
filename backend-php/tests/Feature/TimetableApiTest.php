<?php

namespace Tests\Feature;

use App\Models\Department;
use App\Models\Section;
use App\Models\Teacher;
use App\Models\TimetableEntry;
use Tests\TestCase;

/**
 * GET /api/timetable, from test_list_timetable_filters in backend/tests/test_timetable_api.py.
 * Python fills the table through the importer; the importer isn't ported, so
 * the same two Monday rows are made with factories here.
 */
class TimetableApiTest extends TestCase
{
    private Department $dept;

    private Section $section;

    private Teacher $teacher;

    protected function setUp(): void
    {
        parent::setUp();

        $this->dept = Department::factory()->create(['code' => 'SE']);
        $this->section = Section::factory()->create(['department_id' => $this->dept->id]);
        $this->teacher = Teacher::factory()->create();
        foreach ([['08:30:00', '10:00:00'], ['10:00:00', '11:30:00']] as [$start, $end]) {
            TimetableEntry::factory()->create([
                'section_id' => $this->section->id, 'teacher_id' => $this->teacher->id,
                'day_of_week' => 'Monday', 'start_time' => $start, 'end_time' => $end,
            ]);
        }
    }

    public function test_list_timetable_filters(): void
    {
        $this->asRole('teacher');   // every section: a student sees only their own (OwnSectionTest)

        $this->assertCount(2, $this->getJson('/api/timetable')->assertOk()->json());
        $this->assertCount(2, $this->getJson('/api/timetable?day=mon')->json());
        $this->assertSame([], $this->getJson('/api/timetable?day=Tuesday')->json());
        $this->assertCount(2, $this->getJson("/api/timetable?department_id={$this->dept->id}")->json());
        $this->assertSame([], $this->getJson('/api/timetable?department_id=999')->json());
        $this->getJson('/api/timetable?day=xyz')->assertStatus(422)->assertExactJson(['detail' => "Unrecognised day: 'xyz'"]);
    }

    /**
     * R6, R7, Q10 (web_hod.docx): the HOD reads their own department's week
     * and picks any other department's, read-only (the writes are refused in
     * HodReadOnlyTest).
     */
    public function test_a_hod_reads_their_own_and_another_departments_timetable(): void
    {
        $cs = Department::factory()->create(['code' => 'CS']);
        $csSection = Section::factory()->create(['department_id' => $cs->id]);
        TimetableEntry::factory()->create(['section_id' => $csSection->id, 'day_of_week' => 'Wednesday']);
        $this->asRole('hod', ['department_id' => $this->dept->id]);

        $own = $this->getJson("/api/timetable?department_id={$this->dept->id}")->assertOk()->json();
        $this->assertCount(2, $own);
        $this->assertSame([$this->section->id], array_values(array_unique(array_column($own, 'section_id'))));

        $other = $this->getJson("/api/timetable?department_id={$cs->id}")->assertOk()->json();
        $this->assertSame([$csSection->id], array_column($other, 'section_id'));
        $this->assertSame([$csSection->id], array_column(
            $this->getJson("/api/sections?department_id={$cs->id}")->assertOk()->json(), 'id'));
    }

    public function test_coordinator_can_only_view_their_own_department_timetable(): void
    {
        $otherDepartment = Department::factory()->create(['code' => 'CS']);
        $otherSection = Section::factory()->create(['department_id' => $otherDepartment->id]);
        $otherEntry = TimetableEntry::factory()->create([
            'section_id' => $otherSection->id,
            'day_of_week' => 'Tuesday',
        ]);

        $this->asRole('coordinator', ['department_id' => $this->dept->id]);

        // Omitting department_id still limits the coordinator to their own department.
        $rows = $this->getJson('/api/timetable')->assertOk()->json();
        $this->assertCount(2, $rows);
        $this->assertSame(
            [$this->section->id],
            array_values(array_unique(array_column($rows, 'section_id')))
        );

        // A coordinator cannot request another department by changing the query.
        $this->getJson('/api/timetable?department_id='.$otherDepartment->id)->assertForbidden();

        // Explicitly requesting their own department remains supported.
        $this->getJson('/api/timetable?department_id='.$this->dept->id)
            ->assertOk()
            ->assertJsonCount(2);

        $this->assertNotContains($otherEntry->id, array_column($rows, 'id'));
        $this->getJson('/api/timetable?department_id=0')->assertOk()->assertJsonCount(2);   // 0: no filter, own department
    }

    public function test_a_hods_own_classes_in_another_department_still_show(): void
    {
        $otherDepartment = Department::factory()->create(['code' => 'CS']);
        $otherSection = Section::factory()->create(['department_id' => $otherDepartment->id]);
        $teaches = TimetableEntry::factory()->create(['section_id' => $otherSection->id, 'day_of_week' => 'Tuesday']);
        $this->asRole('hod', ['department_id' => $this->dept->id]);

        // My Timetable, the makeup page and swaps ask by teacher: every class of theirs comes back
        $ids = array_column($this->getJson('/api/timetable?teacher_id='.$teaches->teacher_id)->assertOk()->json(), 'id');
        $this->assertContains($teaches->id, $ids);
        // and a HOD may view any department (read-only, Amna's HOD doc)
        $this->assertContains($teaches->id, array_column($this->getJson('/api/timetable?department_id='.$otherDepartment->id)->assertOk()->json(), 'id'));
    }

    public function test_teacher_and_section_filters_for_the_personal_timetable(): void
    {
        TimetableEntry::factory()->create(['day_of_week' => 'Friday']);   // someone else's class
        $this->asRole('teacher');

        $this->assertCount(3, $this->getJson('/api/timetable')->json());
        $this->assertCount(2, $this->getJson("/api/timetable?teacher_id={$this->teacher->id}")->json());
        $this->assertCount(2, $this->getJson("/api/timetable?section_id={$this->section->id}")->json());
        $this->assertCount(3, $this->getJson('/api/timetable?teacher_id=0')->json());   // 0 = no filter, as in Python
    }

    public function test_entry_fields_and_order(): void
    {
        $this->asRole('teacher');   // every section: a student sees only their own (OwnSectionTest)

        $first = TimetableEntry::orderBy('start_time')->first();
        $rows = $this->getJson('/api/timetable')->json();
        $this->assertSame(['08:30:00', '10:00:00'], array_column($rows, 'start_time'));
        $this->assertSame([
            'id' => $first->id, 'section_id' => $this->section->id, 'course_id' => $first->course_id,
            'teacher_id' => $this->teacher->id, 'room_id' => $first->room_id,
            'day_of_week' => 'Monday', 'start_time' => '08:30:00', 'end_time' => '10:00:00',
            'group_label' => null,   // new in PHP: "Group A" for a lab split into groups
        ], $rows[0]);
    }

    public function test_timetable_needs_a_login_and_checks_limits(): void
    {
        $this->getJson('/api/timetable')->assertUnauthorized();

        $this->asRole('teacher');   // every section: a student sees only their own (OwnSectionTest)
        $this->getJson('/api/timetable?limit=2001')->assertStatus(422);
        $this->getJson('/api/timetable?skip=-1')->assertStatus(422);
        $this->assertCount(1, $this->getJson('/api/timetable?limit=1&skip=1')->json());
    }
    public function test_a_coordinator_sees_and_adds_to_their_own_program_only(): void
    {
        // Wajiha's point 12: SE's file also has BSIT sections; SE's coordinator runs BSSE.
        $bsse = Section::factory()->create(['name' => 'BSSE - B35 V-A-Mor', 'department_id' => $this->dept->id]);
        $bsit = Section::factory()->create(['name' => 'BSIT - B9 - 3', 'department_id' => $this->dept->id]);
        $mine = TimetableEntry::factory()->create(['section_id' => $bsse->id, 'day_of_week' => 'Monday']);
        $theirs = TimetableEntry::factory()->create(['section_id' => $bsit->id, 'day_of_week' => 'Monday']);

        $this->asRole('coordinator', ['department_id' => $this->dept->id]);
        $ids = array_column($this->getJson('/api/timetable')->assertOk()->json(), 'id');
        $this->assertContains($mine->id, $ids);
        $this->assertNotContains($theirs->id, $ids);
        $this->assertSame([], $this->getJson("/api/timetable?section_id={$bsit->id}")->assertOk()->json());
        // the class's teacher still sees it (asked by teacher)
        $this->assertContains($theirs->id, array_column($this->getJson('/api/timetable?teacher_id='.$theirs->teacher_id)->json(), 'id'));

        // a coordinator adds classes in the department's draft (#36), for their own program only
        $body = ['course_id' => $mine->course_id, 'day_of_week' => 'Friday', 'start_time' => '10:00', 'end_time' => '10:50'];
        $draft = $this->postJson('/api/timetable-drafts', ['department_id' => $this->dept->id])->assertCreated()->json('id');
        $this->postJson("/api/timetable-drafts/$draft/entries", [...$body, 'section_id' => $bsit->id])->assertForbidden()
            ->assertExactJson(['detail' => 'You can only change the BSSE timetable']);
        $this->postJson("/api/timetable-drafts/$draft/entries", [...$body, 'section_id' => $bsse->id])->assertCreated();

        // an admin and the HOD see the whole department
        $this->asRole('admin');
        $this->assertContains($theirs->id, array_column($this->getJson('/api/timetable?department_id='.$this->dept->id)->json(), 'id'));
        $this->asRole('hod', ['department_id' => $this->dept->id]);
        $this->assertContains($theirs->id, array_column($this->getJson('/api/timetable')->json(), 'id'));
    }
}
