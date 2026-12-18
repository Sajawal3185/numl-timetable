<?php

namespace Tests\Feature;

use App\Models\Course;
use App\Models\Department;
use App\Models\Room;
use App\Models\Section;
use App\Models\Teacher;
use App\Models\User;
use App\Services\DepartmentImport;
use App\Services\TimetableImport\SheetReader;
use Illuminate\Http\UploadedFile;
use Illuminate\Testing\TestResponse;
use Tests\Support\TinyPdf;
use Tests\Support\Workbooks;
use Tests\TestCase;

/** POST /api/departments/{id}/import/{kind}: a department's lists from a file (decided 3 Dec). */
class DepartmentImportTest extends TestCase
{
    private Department $se;

    private Department $cs;

    protected function setUp(): void
    {
        parent::setUp();

        $this->se = Department::factory()->create(['name' => 'Software Engineering', 'code' => 'SE']);
        $this->cs = Department::factory()->create(['name' => 'Computer Science', 'code' => 'CS']);
    }

    private function send(string $kind, string $csv, array $fields = [], ?Department $dept = null, string $name = 'list.csv'): TestResponse
    {
        return $this->post('/api/departments/'.($dept ?? $this->se)->id."/import/$kind",
            ['dry_run' => 'false', ...$fields, 'file' => UploadedFile::fake()->createWithContent($name, $csv)],
            ['Accept' => 'application/json']);
    }

    private function asCoordinator(?Department $dept = null): User
    {
        return $this->asRole('coordinator', ['department_id' => ($dept ?? $this->se)->id]);
    }

    // ------------------------------------------------------------ who and what

    public function test_only_the_departments_hod_coordinator_or_an_admin(): void
    {
        $csv = "Section,Students\nBSSE-5A,45\n";
        foreach (['student', 'teacher'] as $role) {
            $this->asRole($role, ['department_id' => $this->se->id]);
            $this->send('sections', $csv)->assertForbidden();
        }
        foreach (['hod', 'coordinator'] as $role) {
            $this->asRole($role, ['department_id' => $this->cs->id]);
            $this->send('sections', $csv)->assertForbidden()
                ->assertExactJson(['detail' => "You can only manage your own department's data"]);
        }
        $this->asRole('hod', ['department_id' => $this->se->id]);
        $this->send('sections', $csv)->assertOk();
        $this->asRole('admin');
        $this->send('sections', $csv, dept: $this->cs)->assertOk();
        $this->send('sections', $csv, dept: (new Department)->forceFill(['id' => 999]))->assertNotFound();
        $this->post("/api/departments/{$this->se->id}/import/students", [], ['Accept' => 'application/json'])->assertNotFound();
    }

    public function test_bad_files(): void
    {
        $this->asCoordinator();

        $this->send('rooms', 'abc', name: 'x.docx')->assertStatus(400)->assertExactJson(['detail' => 'Upload an .xlsx, .xls, .csv or .pdf file']);
        $this->send('rooms', '', name: 'x.csv')->assertStatus(400)->assertExactJson(['detail' => 'Uploaded file is empty']);
        $this->send('rooms', 'not a workbook', name: 'x.xlsx')->assertStatus(400);
        $this->send('rooms', "a,b\n1,2\n", ['dry_run' => 'maybe'])->assertStatus(422);
        $this->send('rooms', "Something,Else\n1,2\n")->assertOk()->assertJsonPath('rows_read', 0)
            ->assertJsonPath('issues.0.message', 'No header row found: near the top, a row needs a column called "room"');
    }

    public function test_upload_rejects_a_file_that_identifies_as_another_list_category(): void
    {
        $this->asCoordinator();

        $this->send('courses', "Teacher Name,Email\nDr. Ali,ali@numl.edu.pk\n")
            ->assertStatus(422)
            ->assertExactJson(['detail' => 'This file appears to contain a teachers list, but you selected courses. Choose the matching file category.']);

        $this->send('rooms', "Code,Title,Credit Hours\nSE101,Software Design,3\n")
            ->assertStatus(422)
            ->assertExactJson(['detail' => 'This file appears to contain a courses list, but you selected rooms. Choose the matching file category.']);

        $this->send('teachers', "Section,Semester,Students\nBSSE-5A,5,45\n")
            ->assertStatus(422)
            ->assertExactJson(['detail' => 'This file appears to contain a sections list, but you selected teachers. Choose the matching file category.']);
    }

    // ------------------------------------------------------------ dry run

    public function test_a_dry_run_reports_and_saves_nothing(): void
    {
        $this->asCoordinator();

        $r = $this->send('courses', "Course Code,Course Title,Credit Hours,Lab\nSE-311,Software Design,3,no\nSE-313,OS Lab,1,yes\n",
            ['dry_run' => 'true'])->assertOk();
        $this->assertSame([true, 2, 2, 0], [$r->json('dry_run'), $r->json('rows_read'), $r->json('created'), Course::count()]);
        $this->assertSame(['code' => 'SE-311', 'title' => 'Software Design', 'credit_hours' => '3', 'is_lab' => 'no'], $r->json('preview.0'));
        // the default is a dry run too
        $this->post("/api/departments/{$this->se->id}/import/courses",
            ['file' => UploadedFile::fake()->createWithContent('c.csv', "Code,Title\nSE-1,A\n")], ['Accept' => 'application/json'])
            ->assertOk()->assertJsonPath('dry_run', true);
        $this->assertSame(0, Course::count());
    }

    // ------------------------------------------------------------ each kind

    public function test_courses_are_added_then_updated_never_cleared(): void
    {
        $this->asCoordinator();

        $this->send('courses', "Code,Title,Credits,Lab\nSE-311,Software Design,3,no\nse-313,OS Lab,1,yes\n")
            ->assertOk()->assertJsonPath('created', 2);
        $r = $this->send('courses', "Code,Title,Credits\nSE-311,Software Design and Architecture,\nSE-313,OS Lab,1\n")->assertOk();
        $this->assertSame([0, 1, 1], [$r->json('created'), $r->json('updated'), $r->json('unchanged')]);

        $course = Course::where('code', 'SE-311')->first();
        $this->assertSame(['Software Design and Architecture', 3, false, $this->se->id],
            [$course->title, $course->credit_hours, $course->is_lab, $course->department_id]);   // empty credits kept 3
        $this->assertTrue(Course::where('code', 'se-313')->value('is_lab'));
    }

    public function test_sections_with_student_counts(): void
    {
        $this->asCoordinator();

        $r = $this->send('sections', "Section,Semester,Strength\nBSSE-5A,5,45\nBSSE-5B,5,0\nBSSE-5C,13,30\nBSSE-5A,5,46\n")->assertOk();
        $this->assertSame(1, $r->json('created'));
        $this->assertSame([
            ['row' => 3, 'message' => 'student count should be a whole number from 1 to 1000'],
            ['row' => 4, 'message' => 'semester should be a whole number from 1 to 12'],
            ['row' => 5, 'message' => 'Same section as row 2: skipped'],
        ], array_map(fn ($i) => ['row' => $i['row'], 'message' => $i['message']], $r->json('issues')));
        $this->assertSame([45, 5], [Section::first()->student_count, Section::first()->semester]);
    }

    public function test_teachers_get_their_email_and_accounts_are_linked(): void
    {
        $signedUp = User::factory()->teacher()->create(['email' => 'ahmed.raza@numl.edu.pk', 'department_id' => $this->se->id]);
        $signedUp->forceFill(['email_verified_at' => now()])->save();   // signup proved the address
        Teacher::factory()->create(['name' => 'Dr. Usman Ali', 'department_id' => $this->cs->id]);
        $imported = Teacher::factory()->create(['name' => 'Mr. Bilal Ahmed', 'department_id' => null]);   // no department yet
        $this->asCoordinator();

        $r = $this->send('teachers', "Teacher Name,Email\n"
            ."Dr. Ahmed Raza,Ahmed.Raza@numl.edu.pk\n"   // has an account: linked now
            ."Mr. Bilal Ahmed,bilal@numl.edu.pk\n"       // imported earlier: gets the department and email
            ."Ms. Sara Khan,\n"                          // no email: a record only
            ."Dr. Usman Ali,usman@numl.edu.pk\n"         // on CS's list
            ."Mr. Zain,zain@gmail.com\n")->assertOk();

        $this->assertSame([2, 1, 1], [$r->json('created'), $r->json('updated'), $r->json('linked')]);
        $this->assertSame(['Dr. Usman Ali is on CS\'s list; ask an admin to move them', 'email should be a NUML staff email (name@numl.edu.pk)'],
            array_column($r->json('issues'), 'message'));
        $this->assertSame($signedUp->id, Teacher::where('name', 'Dr. Ahmed Raza')->value('user_id'));
        $this->assertSame([$this->se->id, 'bilal@numl.edu.pk'], [$imported->fresh()->department_id, $imported->fresh()->email]);

        // one record per email
        $this->send('teachers', "Name,Email\nMs. Sara Khan,bilal@numl.edu.pk\n")->assertOk()
            ->assertJsonPath('issues.0.message', 'bilal@numl.edu.pk is already the email of Mr. Bilal Ahmed');
    }

    public function test_rooms_belong_to_the_department(): void
    {
        $shared = Room::factory()->create(['name' => 'LT-1', 'capacity' => 150, 'department_id' => null]);
        Room::factory()->create(['name' => 'CS-LAB', 'department_id' => $this->cs->id]);
        $this->asCoordinator();

        $r = $this->send('rooms', "Room No.,Capacity,Type,Building\nR-101,45,Lecture,Block A\nLab-2,30,Computer Lab,\nLT-1,160,,\nCS-LAB,40,lab,\nR-102,big,,\n")->assertOk();
        $this->assertSame(2, $r->json('created'));
        $this->assertSame([
            'LT-1 is a shared room: only an admin can give it to a department',
            'CS-LAB belongs to CS',
            'capacity should be a whole number from 1 to 1000',
        ], array_column($r->json('issues'), 'message'));
        $this->assertSame(['lecture', 'lab'], [Room::where('name', 'R-101')->value('room_type'), Room::where('name', 'Lab-2')->value('room_type')]);
        $this->assertSame([$this->se->id, 'Block A'], [Room::where('name', 'R-101')->value('department_id'), Room::where('name', 'R-101')->value('building')]);

        // an admin's upload gives a shared room to the department
        $this->asRole('admin');
        $this->send('rooms', "Room,Capacity\nLT-1,160\n")->assertOk()->assertJsonPath('updated', 1);
        $this->assertSame([$this->se->id, 160], [$shared->fresh()->department_id, $shared->fresh()->capacity]);
    }

    public function test_an_excel_file_with_two_sheets_and_a_title_row(): void
    {
        $this->asCoordinator();
        $xlsx = Workbooks::xlsx([
            'Fall 2026' => [['SE department sections', null], ['Section', 'Students'], ['BSSE-5A', 45], [null, null], ['BSSE-5B', 38]],
            'Notes' => [['nothing here']],
        ]);

        $r = $this->send('sections', $xlsx, name: 'sections.xlsx')->assertOk();
        $this->assertSame([2, ['Fall 2026'], ['Notes']], [$r->json('created'), $r->json('sheets_read'), $r->json('sheets_skipped')]);
        $this->assertSame(38, Section::where('name', 'BSSE-5B')->value('student_count'));
    }

    public function test_a_pdf_list_whose_second_page_has_no_header(): void
    {
        $this->asCoordinator();
        $pdf = TinyPdf::make([
            [[50, 750, 'Name'], [250, 750, 'Email'], [50, 730, 'Dr. Ahmed Raza'], [250, 730, 'ahmed.raza@numl.edu.pk']],
            [[50, 750, 'Ms. Sara Khan'], [250, 750, 'sara.khan@numl.edu.pk']],
        ]);

        $r = $this->send('teachers', $pdf, name: 'teachers.pdf')->assertOk();
        $this->assertSame([2, []], [$r->json('created'), $r->json('issues')]);
        $this->assertSame('sara.khan@numl.edu.pk', Teacher::where('name', 'Ms. Sara Khan')->value('email'));
    }

    // ------------------------------------------------------------ review of #137

    public function test_a_blank_or_missing_dry_run_only_checks(): void
    {
        $this->asCoordinator();
        foreach ([['dry_run' => ''], ['dry_run' => '  ']] as $fields) {
            $this->send('sections', "Section\nBSSE-5A\n", $fields)->assertOk()->assertJsonPath('dry_run', true);
        }
        $this->post("/api/departments/{$this->se->id}/import/sections",
            ['file' => UploadedFile::fake()->createWithContent('list.csv', "Section\nBSSE-5A\n")], ['Accept' => 'application/json'])
            ->assertOk()->assertJsonPath('dry_run', true);
        $this->assertSame(0, Section::count());
    }

    public function test_an_unreadable_file_gets_a_plain_message(): void
    {
        $this->asCoordinator();
        $this->send('rooms', 'not a workbook', name: 'x.xlsx')->assertStatus(400)
            ->assertExactJson(['detail' => SheetReader::UNREADABLE]);   // the library's text (paths) is only logged
    }

    public function test_a_teacher_name_prefers_this_departments_record(): void
    {
        Teacher::factory()->create(['name' => 'Ahmed Khan', 'department_id' => $this->cs->id]);   // older, another department
        $ours = Teacher::factory()->create(['name' => 'Ahmed Khan', 'department_id' => $this->se->id]);
        Teacher::factory()->create(['name' => 'Sara Khan', 'department_id' => $this->cs->id]);
        $loose = Teacher::factory()->create(['name' => 'Sara Khan', 'department_id' => null]);   // no department: ours to take
        $this->asCoordinator();

        $r = $this->send('teachers', "Name,Email\nahmed khan,ahmed.khan@numl.edu.pk\nSara Khan,\n")->assertOk();
        $this->assertSame([[], 0, 2], [$r->json('issues'), $r->json('created'), $r->json('updated') + $r->json('unchanged')]);
        $this->assertSame('ahmed.khan@numl.edu.pk', $ours->fresh()->email);
        $this->assertSame($this->se->id, $loose->fresh()->department_id);
    }

    public function test_linking_by_email_needs_a_proved_address(): void
    {
        // email_verified_at NULL: no code proved this inbox (review of #137)
        $typed = User::factory()->teacher()->create(['email' => 'nadia@numl.edu.pk', 'department_id' => $this->se->id]);
        $this->asCoordinator();

        $r = $this->send('teachers', "Name,Email
Nadia Malik,Nadia@NUML.edu.pk
")->assertOk();
        $this->assertSame([1, 0], [$r->json('created'), $r->json('linked')]);
        $this->assertSame('nadia@numl.edu.pk', Teacher::where('name', 'Nadia Malik')->value('email'));   // lowercased
        $this->assertNull(Teacher::where('name', 'Nadia Malik')->value('user_id'));

        // once a code proves it, the same list links it
        $typed->forceFill(['email_verified_at' => now()])->save();
        $this->send('teachers', "Name,Email
Nadia Malik,nadia@numl.edu.pk
")->assertOk()->assertJsonPath('linked', 1);
        $this->assertSame($typed->id, Teacher::where('name', 'Nadia Malik')->value('user_id'));
    }

    public function test_linking_by_email_needs_the_same_department(): void
    {
        $csTeacher = User::factory()->teacher()->create(['email' => 'ali@numl.edu.pk', 'department_id' => $this->cs->id]);
        $student = User::factory()->role('student')->create(['email' => 'hina@numl.edu.pk']);
        User::whereKey([$csTeacher->id, $student->id])->update(['email_verified_at' => now()]);   // so only the department and role refuse
        $this->asCoordinator();

        $r = $this->send('teachers', "Name,Email\nDr. Ali,ali@numl.edu.pk\nHina,hina@numl.edu.pk\n")->assertOk();
        $this->assertSame(0, $r->json('linked'));   // another department's account, and a student: by hand only
        $this->assertSame(0, Teacher::whereIn('user_id', [$csTeacher->id, $student->id])->count());
    }

    public function test_room_and_course_types_are_whole_words(): void
    {
        $this->asCoordinator();
        $r = $this->send('rooms', "Room,Type\nA,Computer Lab 2\nB,Lecture Hall\nC,Seminar Room\nD,Auditorium\nE,Available\n")->assertOk();

        $this->assertSame(['type should be lab or lecture'], array_column($r->json('issues'), 'message'));   // "Available" only
        $this->assertSame(['A' => 'lab', 'B' => 'lecture', 'C' => 'lecture', 'D' => 'lecture'],
            Room::orderBy('name')->pluck('room_type', 'name')->all());
    }

    public function test_the_header_is_the_row_that_names_the_most_columns(): void
    {
        $this->asCoordinator();
        // "Faculty" alone would pass for a header (it is a name for the name column)
        $r = $this->send('teachers', "Faculty\nName,Email\nDr. Ahmed Raza,ahmed.raza@numl.edu.pk\n")->assertOk();

        $this->assertSame([1, []], [$r->json('created'), $r->json('issues')]);
        $this->assertSame('ahmed.raza@numl.edu.pk', Teacher::where('name', 'Dr. Ahmed Raza')->value('email'));
    }

    public function test_an_admin_is_told_before_saving_that_a_shared_room_changes_hands(): void
    {
        Room::factory()->create(['name' => 'LT-1', 'department_id' => null]);
        $this->asRole('admin');

        $this->send('rooms', "Room,Capacity\nLT-1,160\nR-9,40\n", ['dry_run' => 'true'])->assertOk()
            ->assertJsonPath('notes', ['LT-1 is a shared room now: saving gives it to SE, and other departments can no longer book it.']);
        $this->assertNull(Room::where('name', 'LT-1')->value('department_id'));   // a check changes nothing
    }

    public function test_a_file_has_at_most_max_rows(): void
    {
        $this->asCoordinator();
        $csv = "Section\n".implode("\n", array_map(fn ($i) => "S-$i", range(1, DepartmentImport::MAX_ROWS + 1)))."\n";

        $this->send('sections', $csv)->assertStatus(422)->assertJsonPath('detail',
            'The file has '.(DepartmentImport::MAX_ROWS + 1).' rows; a department list takes at most '.DepartmentImport::MAX_ROWS.'. Is it the right file?');
        $this->assertSame(0, Section::count());
    }

    public function test_a_section_without_a_department_may_use_shared_rooms_only(): void
    {
        Room::factory()->create(['name' => 'Shared', 'department_id' => null]);
        Room::factory()->create(['name' => 'SE-1', 'department_id' => $this->se->id]);

        $this->assertSame(['Shared'], Room::usableBy(null)->pluck('name')->all());   // used to be a TypeError
        $this->assertSame(['SE-1', 'Shared'], Room::usableBy($this->se->id)->orderBy('name')->pluck('name')->all());
    }

    // ------------------------------------------------------------ rooms and makeups

    public function test_makeups_use_the_sections_department_rooms_and_shared_ones(): void
    {
        $section = Section::factory()->create(['department_id' => $this->se->id, 'student_count' => 30]);
        $course = Course::factory()->create(['department_id' => $this->se->id, 'is_lab' => false]);
        $teacher = Teacher::factory()->create(['department_id' => $this->se->id]);
        $theirs = Room::factory()->create(['name' => 'CS-1', 'capacity' => 40, 'department_id' => $this->cs->id]);
        Room::factory()->create(['name' => 'SE-1', 'capacity' => 40, 'department_id' => $this->se->id]);
        Room::factory()->create(['name' => 'Shared', 'capacity' => 40, 'department_id' => null]);
        $this->asRole('admin');

        $slots = $this->postJson('/api/makeup/find-slots', ['section_id' => $section->id, 'teacher_id' => $teacher->id,
            'course_id' => $course->id, 'days' => ['Monday']])->assertOk()->json();
        $names = collect($slots)->flatMap(fn ($s) => [$s['recommended_room']['room_name'], ...array_column($s['fallback_rooms'], 'room_name')])->unique()->sort()->values()->all();
        $this->assertSame(['SE-1', 'Shared'], $names);

        $this->postJson('/api/makeup', ['course_id' => $course->id, 'section_id' => $section->id, 'teacher_id' => $teacher->id,
            'room_id' => $theirs->id, 'day_of_week' => 'Monday', 'start_time' => '08:00', 'end_time' => '09:00'])->assertStatus(409)
            ->assertExactJson(['detail' => "That room belongs to another department; use one of the section's department's rooms or a shared one"]);
    }
}
