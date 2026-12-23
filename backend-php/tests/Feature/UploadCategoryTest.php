<?php

namespace Tests\Feature;

use App\Models\Course;
use App\Models\Department;
use App\Models\Room;
use App\Models\Section;
use App\Models\Teacher;
use App\Models\TimetableEntry;
use Illuminate\Http\UploadedFile;
use Illuminate\Testing\TestResponse;
use Tests\TestCase;

/**
 * The server refuses a file that belongs to another category than the one chosen, so
 * skipping the page's checks does not get a wrong file saved (PR 5).
 */
class UploadCategoryTest extends TestCase
{
    private Department $se;

    protected function setUp(): void
    {
        parent::setUp();

        $this->se = Department::factory()->create(['name' => 'Software Engineering', 'code' => 'SE']);
        $this->asRole('admin');
    }

    private function list(string $kind, string $csv, string $dryRun = 'false'): TestResponse
    {
        return $this->post("/api/departments/{$this->se->id}/import/$kind",
            ['dry_run' => $dryRun, 'file' => UploadedFile::fake()->createWithContent('file.csv', $csv)],
            ['Accept' => 'application/json']);
    }

    private function timetable(string $csv, string $dryRun = 'false'): TestResponse
    {
        return $this->post('/api/timetable/import',
            ['department_code' => 'SE', 'dry_run' => $dryRun, 'file' => UploadedFile::fake()->createWithContent('file.csv', $csv)],
            ['Accept' => 'application/json']);
    }

    private const TEACHERS = "Teacher Name,Email\nDr. Ali,ali@numl.edu.pk\n";

    private const COURSES = "Code,Title,Credits\nSE-311,Software Design,3\n";

    private const SECTIONS = "Section,Semester,Students\nBSSE-5A,5,45\n";

    private const ROOMS = "Room,Capacity,Building\nR-101,45,Block A\n";

    private const TIMETABLE = "Section,Day,Start,End,Course Code,Course Title,Teacher,Room\nBSSE-4A,Monday,08:30,10:00,SE201,Software Design,Dr. Ali,R-2\n";

    public function test_a_file_of_another_list_is_refused_in_a_check_and_in_a_save(): void
    {
        $wrong = [
            ['courses', self::TEACHERS, 'a teachers list'],
            ['teachers', self::COURSES, 'a courses list'],
            ['teachers', self::SECTIONS, 'a sections list'],
            ['sections', self::ROOMS, 'a rooms list'],
            ['courses', self::ROOMS, 'a rooms list'],
        ];
        foreach ($wrong as [$kind, $csv, $looksLike]) {
            foreach (['true', 'false'] as $dryRun) {
                $r = $this->list($kind, $csv, $dryRun)->assertStatus(422);
                $this->assertStringStartsWith("This file looks like $looksLike, not a $kind list.", $r->json('detail'), "$kind, dry_run=$dryRun");
            }
        }
        $this->assertSame([0, 0, 0, 0], [Teacher::count(), Course::count(), Section::count(), Room::count()]);
    }

    public function test_a_file_that_fits_another_list_better_is_refused(): void
    {
        // name and email: a teachers list, though a sections list needs only a name
        $this->list('sections', self::TEACHERS)->assertStatus(422)
            ->assertJsonPath('detail', fn ($d) => str_starts_with($d, 'This file looks like a teachers list, not a sections list.'));
        $this->assertSame(0, Section::count());
    }

    public function test_a_file_of_the_chosen_category_is_accepted(): void
    {
        $this->list('teachers', self::TEACHERS)->assertOk()->assertJsonPath('created', 1);
        $this->list('courses', self::COURSES)->assertOk()->assertJsonPath('created', 1);
        $this->list('sections', self::SECTIONS)->assertOk()->assertJsonPath('created', 1);
        $this->list('rooms', self::ROOMS)->assertOk()->assertJsonPath('created', 1);
    }

    public function test_a_name_only_file_fits_several_lists_and_is_not_refused(): void
    {
        foreach (['teachers', 'sections', 'rooms'] as $kind) {
            $this->list($kind, "Name\nSomebody\n", 'true')->assertOk();
        }
    }

    public function test_a_file_that_is_nothing_we_know_is_left_to_the_import_report(): void
    {
        $this->list('rooms', "Something,Else\n1,2\n")->assertOk()->assertJsonPath('rows_read', 0);
    }

    public function test_a_timetable_is_not_accepted_as_a_list_nor_a_list_as_a_timetable(): void
    {
        foreach (['teachers', 'courses', 'sections', 'rooms'] as $kind) {
            $r = $this->list($kind, self::TIMETABLE)->assertStatus(422);
            $this->assertStringStartsWith("This file looks like a timetable, not a $kind list.", $r->json('detail'));
        }
        foreach ([self::TEACHERS => 'a teachers list', self::COURSES => 'a courses list', self::SECTIONS => 'a sections list', self::ROOMS => 'a rooms list'] as $csv => $looksLike) {
            foreach (['true', 'false'] as $dryRun) {
                $r = $this->timetable($csv, $dryRun)->assertStatus(422);
                $this->assertStringStartsWith("This file looks like $looksLike, not a timetable.", $r->json('detail'));
            }
        }
        $this->assertSame(0, TimetableEntry::count());
    }

    public function test_a_timetable_with_no_valid_class_is_still_a_timetable(): void
    {
        // the header of a timetable and one bad row: reported as a timetable, not taken for a teachers or rooms list
        $this->timetable("Day,Time,Course,Teacher,Room\nMonday,bad,X,Y,Z\n")->assertOk()->assertJsonPath('rows_valid', 0);
    }

    public function test_a_real_timetable_still_imports(): void
    {
        $this->timetable(self::TIMETABLE, 'true')->assertOk()->assertJsonPath('rows_parsed', 1);
    }
}
