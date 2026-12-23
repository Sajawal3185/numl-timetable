<?php

namespace Tests\Feature;

use App\Models\Course;
use App\Models\Department;
use App\Models\Event;
use App\Models\MakeupClass;
use App\Models\Room;
use App\Models\Section;
use App\Models\Teacher;
use App\Models\TimetableEntry;
use App\Models\User;
use App\Support\Roles;
use Illuminate\Http\UploadedFile;
use Illuminate\Testing\TestResponse;
use PHPUnit\Framework\Attributes\DataProvider;
use Tests\Support\Workbooks;
use Tests\TestCase;

/**
 * The HOD reviews; they don't write (web_hod.docx, decided 18 Dec):
 *   R1-R4  every timetable write route refuses a HOD: import, POST, PUT, DELETE
 *   Q7     the HOD has no rooms, events, sections or department-list imports either
 *   R39    a HOD books makeups for nobody but themselves
 *
 * Every refusal is checked for the HOD of the department that owns the data AND
 * the HOD of another department, and every one is followed by a look at the
 * database: a 403 that still wrote something would be worse than no check.
 * The coordinator of the department still does each of these (the existing
 * tests of each module cover that; a few are repeated here so this file shows
 * the whole grid in one place).
 */
class HodReadOnlyTest extends TestCase
{
    private Department $se;

    private Department $cs;

    private Section $section;

    private Course $course;

    private Room $room;

    private Teacher $teacher;

    private TimetableEntry $entry;

    private Event $event;

    protected function setUp(): void
    {
        parent::setUp();

        $this->se = Department::factory()->create(['code' => 'SE', 'name' => 'Software Engineering']);
        $this->cs = Department::factory()->create(['code' => 'CS', 'name' => 'Computer Science']);
        $this->section = Section::factory()->create(['name' => 'BSSE-5A', 'department_id' => $this->se->id, 'student_count' => 40]);
        $this->course = Course::factory()->create(['code' => 'SE-312', 'department_id' => $this->se->id]);
        $this->room = Room::factory()->create(['name' => 'R-101', 'capacity' => 60, 'department_id' => $this->se->id]);
        $teacherUser = User::factory()->teacher()->create(['department_id' => $this->se->id]);
        $this->teacher = Teacher::factory()->create(['department_id' => $this->se->id, 'user_id' => $teacherUser->id]);
        $this->entry = TimetableEntry::factory()->create([
            'section_id' => $this->section->id, 'course_id' => $this->course->id, 'teacher_id' => $this->teacher->id,
            'room_id' => $this->room->id, 'day_of_week' => 'Monday', 'start_time' => '08:30:00', 'end_time' => '10:00:00',
        ]);
        $this->event = Event::create(['title' => 'Midterms', 'event_type' => 'deadline', 'start_date' => '2026-10-20',
            'department_id' => $this->se->id]);
    }

    /** The HOD of SE (their own department) and the HOD of CS (another one). */
    public static function hods(): array
    {
        return ['own department' => ['se'], 'other department' => ['cs']];
    }

    private function asHod(string $dept): User
    {
        return $this->asRole(Roles::HOD, ['department_id' => $this->{$dept}->id]);
    }

    /** What every write below could have changed, to compare before and after. */
    private function snapshot(): array
    {
        return [
            TimetableEntry::orderBy('id')->get()->toArray(),
            Room::orderBy('id')->get()->toArray(),
            Event::orderBy('id')->get()->toArray(),
            Section::orderBy('id')->get()->toArray(),
            Course::orderBy('id')->get()->toArray(),
            Teacher::orderBy('id')->get()->toArray(),
            MakeupClass::count(),
        ];
    }

    private function denied(TestResponse $r): void
    {
        // Route middleware answers before the controller: the one shared message.
        $r->assertForbidden()->assertExactJson(['detail' => Roles::DENIED]);
    }

    // ---------------------------------------------------------- R1-R4 timetable

    #[DataProvider('hods')]
    public function test_hod_cannot_import_a_timetable(string $dept): void
    {
        $this->asHod($dept);
        $before = $this->snapshot();
        foreach (['true', 'false'] as $dryRun) {   // not even a preview: the upload is the coordinator's job
            $this->denied($this->post('/api/timetable/import', ['department_code' => 'SE', 'dry_run' => $dryRun, 'replace' => 'true',
                'file' => UploadedFile::fake()->createWithContent('se.xlsx', Workbooks::apiFlat())], ['Accept' => 'application/json']));
        }
        $this->assertSame($before, $this->snapshot());
    }

    #[DataProvider('hods')]
    public function test_hod_cannot_add_change_or_remove_a_class(string $dept): void
    {
        $this->asHod($dept);
        $before = $this->snapshot();
        $this->denied($this->postJson('/api/timetable', ['section_id' => $this->section->id, 'course_id' => $this->course->id,
            'day_of_week' => 'Tuesday', 'start_time' => '08:30', 'end_time' => '10:00']));
        $this->denied($this->putJson("/api/timetable/{$this->entry->id}", ['day_of_week' => 'Friday']));
        $this->denied($this->deleteJson("/api/timetable/{$this->entry->id}"));
        $this->assertSame($before, $this->snapshot());
    }

    public function test_the_departments_coordinator_changes_a_class_through_a_draft(): void
    {
        // R8, Q2: not live any more; in the department's draft, which the HOD approves
        $this->asRole(Roles::COORDINATOR, ['department_id' => $this->se->id]);
        $was = $this->entry->day_of_week;
        $this->putJson("/api/timetable/{$this->entry->id}", ['day_of_week' => 'Friday'])->assertForbidden();
        $draft = $this->postJson('/api/timetable-drafts', ['department_id' => $this->se->id])->assertCreated()->json();
        $copy = collect($draft['entries'])->firstWhere('source_entry_id', $this->entry->id);
        $this->putJson("/api/timetable-drafts/{$draft['id']}/entries/{$copy['id']}", ['day_of_week' => 'Friday'])
            ->assertOk()->assertJsonPath('day_of_week', 'Friday');
        $this->assertSame($was, $this->entry->fresh()->day_of_week);
    }

    // ---------------------------------------------------------- Q7 rooms, events, sections, lists

    #[DataProvider('hods')]
    public function test_hod_cannot_add_or_change_a_room(string $dept): void
    {
        $this->asHod($dept);
        $before = $this->snapshot();
        $this->denied($this->postJson('/api/rooms', ['name' => 'R-999', 'capacity' => 40]));
        $this->denied($this->putJson("/api/rooms/{$this->room->id}", ['capacity' => 80]));
        $this->assertSame($before, $this->snapshot());
    }

    #[DataProvider('hods')]
    public function test_hod_cannot_add_change_or_delete_an_event(string $dept): void
    {
        $this->asHod($dept);
        $before = $this->snapshot();
        $this->denied($this->postJson('/api/events', ['title' => 'Viva', 'event_type' => 'deadline', 'start_date' => '2026-11-01',
            'department_id' => $this->{$dept}->id]));
        $this->denied($this->putJson("/api/events/{$this->event->id}", ['title' => 'Finals']));
        $this->denied($this->deleteJson("/api/events/{$this->event->id}"));
        $this->assertSame($before, $this->snapshot());
    }

    #[DataProvider('hods')]
    public function test_hod_cannot_set_a_sections_student_count(string $dept): void
    {
        $this->asHod($dept);
        $this->denied($this->putJson("/api/sections/{$this->section->id}", ['student_count' => 55]));
        $this->assertSame(40, $this->section->fresh()->student_count);
    }

    #[DataProvider('hods')]
    public function test_hod_cannot_upload_any_department_list(string $dept): void
       {
        $this->asHod($dept);
        $before = $this->snapshot();
        $files = ['teachers' => "Name,Email\nMr. New,new@numl.edu.pk\n", 'courses' => "Code,Title\nSE-999,New\n",
            'sections' => "Section,Students\nBSSE-5A,45\n", 'rooms' => "Room,Capacity\nR-500,40\n"];
        foreach ([$this->se->id, $this->cs->id] as $departmentId) {
            foreach ($files as $kind => $csv) {
                $this->denied($this->post("/api/departments/$departmentId/import/$kind",
                    ['dry_run' => 'false', 'file' => UploadedFile::fake()->createWithContent('list.csv', $csv)], ['Accept' => 'application/json']));
            }
        }
        $this->assertSame($before, $this->snapshot());
    }

    // ---------------------------------------------------------- R39 makeups for others

    #[DataProvider('hods')]
    public function test_hod_cannot_search_or_book_a_makeup_for_another_teacher(string $dept): void
    {
        $this->asHod($dept);
        $body = ['course_id' => $this->course->id, 'section_id' => $this->section->id, 'teacher_id' => $this->teacher->id];
        $this->postJson('/api/makeup/find-slots', $body)->assertForbidden()
            ->assertExactJson(['detail' => 'You can only book makeup classes for yourself']);
        $this->postJson('/api/makeup', [...$body, 'room_id' => $this->room->id, 'day_of_week' => 'Tuesday',
            'start_time' => '11:00', 'end_time' => '12:00'])->assertForbidden()
            ->assertExactJson(['detail' => 'You can only book makeup classes for yourself']);
        $this->assertSame(0, MakeupClass::count());
    }

    // ---------------------------------------------------------- what the HOD still reads

    public function test_hod_still_reads_the_timetable_rooms_and_events(): void
    {
        $this->asHod('se');
        $this->getJson("/api/timetable?department_id={$this->se->id}")->assertOk()->assertJsonCount(1);
        $this->getJson("/api/timetable?department_id={$this->cs->id}")->assertOk()->assertJsonCount(0);   // R7, Q10: any department
        $this->getJson('/api/rooms')->assertOk();
        $this->getJson('/api/events')->assertOk();
        $this->getJson("/api/sections?department_id={$this->se->id}")->assertOk();
    }
}
