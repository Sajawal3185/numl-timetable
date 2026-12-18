<?php

namespace Tests\Feature;

use App\Models\Course;
use App\Models\Department;
use App\Models\Room;
use App\Models\Section;
use App\Models\Teacher;
use Illuminate\Http\UploadedFile;
use Illuminate\Testing\TestResponse;
use Tests\TestCase;

/** A list picked as the wrong kind is refused before anything is read as rows. */
class UploadStructureValidationTest extends TestCase
{
    private Department $se;

    protected function setUp(): void
    {
        parent::setUp();
        $this->se = Department::factory()->create(['name' => 'Software Engineering', 'code' => 'SE']);
        $this->asRole('coordinator', ['department_id' => $this->se->id]);
    }

    private function send(string $kind, string $csv, string $dry = 'false'): TestResponse
    {
        return $this->post("/api/departments/{$this->se->id}/import/$kind",
            ['dry_run' => $dry, 'file' => UploadedFile::fake()->createWithContent('list.csv', $csv)],
            ['Accept' => 'application/json']);
    }

    public function test_a_teachers_file_picked_as_sections_or_rooms_is_refused(): void
    {
        $csv = "Name,Email\nDr. Ahmed Raza,ahmed.raza@numl.edu.pk\n";

        $this->send('sections', $csv)->assertStatus(422)
            ->assertJsonPath('detail', 'This file looks like a teachers list, not a sections list. Pick "Teachers list" in the dropdown, or choose the right file.');
        $this->send('rooms', $csv, 'true')->assertStatus(422)->assertJsonPath('detail', fn ($d) => str_contains($d, 'teachers list'));
        $this->assertSame([0, 0], [Section::count(), Room::count()]);
    }

    public function test_a_rooms_file_picked_as_sections_is_refused(): void
    {
        $this->send('sections', "Name,Capacity,Type,Building\nR-101,45,Lecture,Block A\n")
            ->assertStatus(422)->assertJsonPath('detail', fn ($d) => str_contains($d, 'rooms list'));
        $this->assertSame(0, Section::count());
    }

    public function test_a_sections_file_picked_as_rooms_is_refused(): void
    {
        $this->send('rooms', "Name,Semester,Students\nBSSE-5A,5,45\n")
            ->assertStatus(422)->assertJsonPath('detail', fn ($d) => str_contains($d, 'sections list'));
        $this->assertSame(0, Room::count());
    }

    public function test_a_courses_file_picked_as_sections_is_refused(): void
    {
        $this->send('sections', "Code,Name,Credits\nSE-311,Software Design,3\n")
            ->assertStatus(422)->assertJsonPath('detail', fn ($d) => str_contains($d, 'courses list'));
        $this->assertSame(0, Course::count());
    }

    public function test_a_file_that_suits_the_picked_kind_is_still_accepted(): void
    {
        $this->send('teachers', "Name,Email\nDr. Ahmed Raza,ahmed.raza@numl.edu.pk\n")->assertOk()->assertJsonPath('created', 1);
        $this->send('sections', "Name,Semester,Students\nBSSE-5A,5,45\n")->assertOk()->assertJsonPath('created', 1);
        $this->send('rooms', "Name,Capacity,Type,Building\nR-101,45,Lecture,Block A\n")->assertOk()->assertJsonPath('created', 1);
        $this->send('courses', "Code,Name,Credits\nSE-311,Software Design,3\n")->assertOk()->assertJsonPath('created', 1);
        // a tie is the picked kind's file: "Name, Size" fits sections and rooms equally
        $this->send('sections', "Name,Size\nBSSE-7A,40\n")->assertOk();
        $this->assertSame(1, Teacher::count());
    }
}
