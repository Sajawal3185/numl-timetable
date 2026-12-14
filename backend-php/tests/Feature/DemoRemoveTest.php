<?php

namespace Tests\Feature;

use App\Models\Course;
use App\Models\Department;
use App\Models\MakeupClass;
use App\Models\Notification;
use App\Models\Room;
use App\Models\Section;
use App\Models\SwapRequest;
use App\Models\Teacher;
use App\Models\TimetableEntry;
use App\Models\User;
use App\Services\DemoRemove;
use App\Services\DemoSeed;
use Illuminate\Support\Facades\DB;
use Tests\TestCase;

/** demo:remove: the demo data leaves a database that has real data, and the real data stays. */
class DemoRemoveTest extends TestCase
{
    private Department $se;

    private Section $real;

    protected function setUp(): void
    {
        parent::setUp();
        DemoSeed::run('demo-password-1');
        $this->se = Department::where('code', 'SE')->sole();
        $this->real = Section::factory()->create(['name' => 'BSSE - B34 VI-A-Mor', 'department_id' => $this->se->id]);
    }

    public function test_the_demo_goes_and_the_real_data_stays(): void
    {
        // What staging looked like on 6 Dec: a real admin, a real student who signed
        // up into a demo section, a real timetable that uses the code SE-311 too, a
        // demo swap and makeup, notifications, and a past paper a demo student uploaded.
        $admin = User::factory()->role('admin')->create(['identifier' => 'me@gmail.com', 'email' => 'me@gmail.com']);
        $student = User::factory()->student()->create(['department_id' => $this->se->id, 'section_id' => $this->sectionId('BSSE-5A')]);
        $realTeacher = Teacher::factory()->create(['name' => 'Ms. Sana Ashraf', 'department_id' => $this->se->id]);
        $se311 = Course::where('code', 'SE-311')->sole();
        $realClass = TimetableEntry::factory()->create(['section_id' => $this->real->id, 'course_id' => $se311->id, 'teacher_id' => $realTeacher->id,
            'room_id' => null, 'day_of_week' => 'Monday', 'start_time' => '08:00:00', 'end_time' => '08:50:00']);
        [$a, $b] = TimetableEntry::where('section_id', $this->sectionId('BSSE-5A'))->orderBy('id')->take(2)->get()->all();
        SwapRequest::create(['requester_teacher_id' => $a->teacher_id, 'entry_id' => $a->id, 'target_entry_id' => $b->id, 'status' => 'pending']);
        MakeupClass::create(['course_id' => $a->course_id, 'section_id' => $a->section_id, 'teacher_id' => $a->teacher_id, 'room_id' => $a->room_id,
            'day_of_week' => 'Saturday', 'start_time' => '09:00:00', 'end_time' => '10:00:00', 'created_by' => $this->id('hod-100301')]);
        Notification::create(['user_id' => $this->id('hod-100301'), 'type' => 'swap_approved', 'message' => 'x']);
        Notification::create(['user_id' => $admin->id, 'type' => 'swap_approved', 'message' => 'kept']);
        DB::table('exam_papers')->insert(['course_id' => Course::where('code', 'SE-314')->value('id'), 'title' => 'Mid', 'term' => 'Fall 2025',
            'exam_type' => 'mid', 'file_path' => 'x.pdf', 'original_filename' => 'x.pdf', 'uploaded_by' => $this->id('se-9244330')]);

        $done = DemoRemove::run();

        // the demo
        $this->assertSame(0, Section::whereIn('name', ['BSSE-5A', 'BSSE-5B', 'BSCS-3A'])->count());
        $this->assertSame(0, Teacher::whereIn('name', array_column(DemoSeed::TEACHERS, 0))->count());
        $this->assertSame([0, 0], [SwapRequest::count(), MakeupClass::count()]);
        $this->assertSame([count(DemoSeed::TIMETABLE), 1, 1, 3, 4], [$done['entries'], $done['swaps'], $done['makeups'], $done['sections'], $done['teachers']]);
        $this->assertSame(0, Room::whereIn('name', array_column(DemoSeed::ROOMS, 0))->count(), 'no real class used the demo rooms');
        $this->assertEqualsCanonicalizing(['adm-100001', 'hod-100301', 'crd-100302', 'tr-100201', 'tr-200401', 'cs-9255101', 'se-9244331'],
            $done['accounts_deleted']);
        $this->assertSame(['se-9244330'], $done['accounts_switched_off'], 'uploaded a past paper: kept with it, switched off');
        $uploader = User::where('identifier', 'se-9244330')->sole();
        $this->assertFalse((bool) $uploader->is_active);
        $this->assertSame(1, (int) DB::table('exam_papers')->count());

        // the real data
        $this->assertNotNull($realClass->fresh(), 'the real class stays');
        $this->assertNotNull($realTeacher->fresh());
        $this->assertNotNull($se311->fresh(), 'a demo course a real class uses stays');
        $this->assertNotNull(Course::where('code', 'SE-314')->first(), 'and one a past paper uses');
        $this->assertSame(0, Course::whereIn('code', ['SE-312', 'SE-313', 'SE-315', 'CS-201'])->count(), 'the unused demo courses go');
        $this->assertContains('course SE-311 (used by timetable_entries)', $done['kept']);
        $this->assertNotNull($admin->fresh());
        $this->assertSame(['kept'], Notification::pluck('message')->all());
        $this->assertNull($student->fresh()->section_id, 'the real student chooses their section again');
        $this->assertSame(1, $done['students_without_section']);

        $again = DemoRemove::run();
        $this->assertSame([0, 0, []], [$again['entries'], $again['sections'], $again['accounts_deleted']], 'a second run finds nothing');
    }

    public function test_the_demo_admin_stays_when_no_other_admin_exists(): void
    {
        $done = DemoRemove::run();

        $this->assertNotNull(User::where('identifier', 'adm-100001')->first());
        $this->assertNotContains('adm-100001', $done['accounts_deleted']);
        $this->assertStringContainsString('the only active admin', implode(' ', $done['kept']));
    }

    public function test_the_command_asks_first(): void
    {
        $this->artisan('demo:remove')->expectsConfirmation('Remove the demo data from this database?', 'no')
            ->expectsOutput('Nothing was removed.')->assertExitCode(2);
        $this->assertSame(3, Section::whereIn('name', ['BSSE-5A', 'BSSE-5B', 'BSCS-3A'])->count());

        $this->artisan('demo:remove')->expectsConfirmation('Remove the demo data from this database?', 'yes')->assertExitCode(0);
        $this->assertSame(0, Section::whereIn('name', ['BSSE-5A', 'BSSE-5B', 'BSCS-3A'])->count());
    }

    private function id(string $identifier): int
    {
        return User::where('identifier', $identifier)->value('id');
    }

    private function sectionId(string $name): int
    {
        return Section::where('name', $name)->value('id');
    }
}
