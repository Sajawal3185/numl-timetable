<?php

namespace Tests\Feature;

use App\Models\Course;
use App\Models\Department;
use App\Models\Notification;
use App\Models\Room;
use App\Models\Section;
use App\Models\Teacher;
use App\Models\TeacherExemptionRequest;
use App\Models\TimetableDraft;
use App\Models\TimetableEntry;
use App\Models\User;
use Illuminate\Testing\TestResponse;
use Tests\TestCase;

/**
 * Class change requests (/api/teacher-exemption-requests): a teacher asks to
 * move one of their classes to any day and time; the coordinator accepts, which
 * moves it, or rejects with a note.
 *
 * SE: Dr. Mine teaches BSSE-5A on Monday 09:00-10:00 in R-1 (the class asked
 * about). CS: Dr. Theirs teaches BSCS-5A on Tuesday 09:00-10:00 in R-1.
 */
class TeacherExemptionApiTest extends TestCase
{
    private const URL = '/api/teacher-exemption-requests';

    /** @var array<string, User> */
    private array $users;

    /** @var array<string, TimetableEntry> */
    private array $entries;

    private Room $room;

    protected function setUp(): void
    {
        parent::setUp();

        $se = Department::factory()->create(['code' => 'SE']);
        $cs = Department::factory()->create(['code' => 'CS']);
        $sectionSe = Section::factory()->create(['name' => 'BSSE-5A', 'department_id' => $se->id, 'student_count' => 40]);
        $sectionCs = Section::factory()->create(['name' => 'BSCS-5A', 'department_id' => $cs->id, 'student_count' => 40]);
        $user = fn (string $role, ?Department $d, array $more = []) => User::factory()->role($role)->create(['department_id' => $d?->id, ...$more]);
        $this->users = [
            'teacher' => $user('teacher', $se), 'teacher2' => $user('teacher', $cs),
            'hod' => $user('hod', $se), 'coordinator' => $user('coordinator', $se), 'coordinator_cs' => $user('coordinator', $cs),
            'admin' => $user('admin', null), 'student' => $user('student', $se, ['section_id' => $sectionSe->id]),
        ];
        $mine = Teacher::factory()->create(['name' => 'Dr. Mine', 'user_id' => $this->users['teacher']->id, 'department_id' => $se->id]);
        $theirs = Teacher::factory()->create(['name' => 'Dr. Theirs', 'user_id' => $this->users['teacher2']->id, 'department_id' => $cs->id]);
        $this->room = $this->room('R-1');
        $slot = ['room_id' => $this->room->id, 'start_time' => '09:00:00', 'end_time' => '10:00:00'];
        $this->entries = [
            'mine' => TimetableEntry::factory()->create([...$slot, 'section_id' => $sectionSe->id, 'teacher_id' => $mine->id, 'day_of_week' => 'Monday',
                'course_id' => Course::factory()->create(['code' => 'SE-1', 'department_id' => $se->id, 'is_lab' => false])->id]),
            'theirs' => TimetableEntry::factory()->create([...$slot, 'section_id' => $sectionCs->id, 'teacher_id' => $theirs->id, 'day_of_week' => 'Tuesday',
                'course_id' => Course::factory()->create(['code' => 'CS-1', 'department_id' => $cs->id, 'is_lab' => false])->id]),
        ];
    }

    // ------------------------------------------------------------ asking

    public function test_a_teacher_asks_for_any_day_and_time_without_a_date(): void
    {
        $this->ask()->assertCreated()->assertJson([
            'status' => 'pending', 'course_code' => 'SE-1', 'section' => 'BSSE-5A', 'class_date' => null,
            'from_day' => 'Monday', 'from_start' => '09:00:00', 'from_end' => '10:00:00',
            'suggested_day' => 'Thursday', 'suggested_start' => '14:00:00', 'suggested_end' => '15:00:00',
            'reason' => 'I have a lab on Monday',
        ]);
        $this->assertClassAt('Monday', '09:00:00', '10:00:00');   // asking moves nothing
    }

    public function test_a_clashing_time_is_accepted_and_the_teacher_is_not_told_of_the_clash(): void
    {
        $this->busy('section', 'Thursday');

        $this->ask()->assertCreated()->assertJsonPath('review', null);
        $this->asUser($this->users['teacher'])->getJson(self::URL)->assertOk()->assertJsonPath('0.review', null);
    }

    public function test_only_the_teacher_of_the_class_may_ask(): void
    {
        $this->ask(['timetable_entry_id' => $this->entries['theirs']->id])->assertForbidden();
        foreach (['hod', 'coordinator', 'admin', 'student'] as $who) {
            $this->ask([], $who)->assertForbidden();
        }
        $this->assertSame(0, TeacherExemptionRequest::count());
    }

    public function test_a_time_the_university_is_closed_or_no_change_is_refused(): void
    {
        foreach ([
            ['suggested_day' => 'Saturday'], ['suggested_day' => 'Funday'], ['suggested_day' => null],
            ['suggested_start' => '07:00', 'suggested_end' => '08:30'], ['suggested_start' => '18:30', 'suggested_end' => '19:30'],
            ['suggested_start' => '15:00', 'suggested_end' => '14:00'], ['suggested_start' => null], ['suggested_end' => 'noon'],
            ['suggested_day' => 'Monday', 'suggested_start' => '09:00', 'suggested_end' => '10:00'],   // where it already is
            ['reason' => 'no'], ['reason' => null],
        ] as $bad) {
            $this->ask($bad)->assertUnprocessable();
        }
        $this->assertSame(0, TeacherExemptionRequest::count());
    }

    public function test_one_waiting_request_per_class(): void
    {
        $id = $this->ask()->assertCreated()->json('id');
        $this->ask(['suggested_day' => 'Friday'])->assertConflict();

        $this->reject($id)->assertOk();
        $this->ask(['suggested_day' => 'Friday'])->assertCreated();   // free to try again
    }

    // ------------------------------------------------------------ accepting

    public function test_accepting_moves_the_class_and_tells_teacher_students_and_hod(): void
    {
        $id = $this->ask()->json('id');

        $this->accept($id)->assertOk()->assertJson(['status' => 'approved', 'from_day' => 'Monday', 'from_start' => '09:00:00', 'suggested_day' => 'Thursday']);

        $this->assertClassAt('Thursday', '14:00:00', '15:00:00', $this->room->id);
        $moved = 'SE-1 for BSSE-5A on Thursday 14:00-15:00 in R-1 (was SE-1 for BSSE-5A on Monday 09:00-10:00 in R-1).';
        $this->assertSame(["Timetable changed: $moved"], $this->notes('teacher'));
        $this->assertSame(["Timetable changed: $moved"], $this->notes('student'));
        $this->assertSame(["Dr. Mine's class moved at their request: $moved"], $this->notes('hod'));
        $this->assertSame([], $this->notes('teacher2'));
        $this->accept($id)->assertConflict();   // decided once
    }

    public function test_a_busy_section_or_teacher_blocks_accepting(): void
    {
        $id = $this->ask()->json('id');
        foreach (['section' => 'BSSE-5A already has', 'teacher' => 'Dr. Mine already teaches'] as $who => $message) {
            $other = $this->busy($who, 'Thursday');

            $review = $this->review($id);
            $this->assertStringContainsString($message, $review['clash']);
            $this->assertNull($review['room_clash']);
            // another room doesn't help
            $this->accept($id, ['room_id' => $this->room('Spare '.$who)->id])->assertConflict()->assertJsonPath('detail', $review['clash']);
            $this->assertClassAt('Monday', '09:00:00', '10:00:00');
            $this->assertSame('pending', TeacherExemptionRequest::find($id)->status);
            $other->delete();
        }
        $this->accept($id)->assertOk();   // the way is clear again
    }

    public function test_a_taken_room_needs_a_free_one(): void
    {
        $id = $this->ask()->json('id');
        $this->busy('room', 'Thursday');
        $free = $this->room('R-2');
        $small = $this->room('Small', ['capacity' => 20]);
        $lab = $this->room('Lab', ['room_type' => 'lab']);
        $otherDepartments = $this->room('CS only', ['department_id' => $this->users['teacher2']->department_id]);

        $review = $this->review($id);
        $this->assertNull($review['clash']);
        $this->assertStringContainsString('R-1 is already used by', $review['room_clash']);
        $names = array_column($review['free_rooms'], 'name');
        $this->assertContains('R-2', $names);
        foreach (['R-1', 'Small', 'Lab', 'CS only'] as $no) {
            $this->assertNotContains($no, $names);
        }

        $this->accept($id)->assertConflict();   // its own room is taken
        foreach ([$small, $lab, $otherDepartments] as $room) {
            $this->accept($id, ['room_id' => $room->id])->assertConflict();
        }
        $this->accept($id, ['room_id' => 999999])->assertConflict();
        $this->assertClassAt('Monday', '09:00:00', '10:00:00');

        $this->accept($id, ['room_id' => $free->id])->assertOk()->assertJsonPath('room', 'R-2');
        $this->assertClassAt('Thursday', '14:00:00', '15:00:00', $free->id);
    }

    public function test_the_class_does_not_clash_with_itself(): void
    {
        $id = $this->ask(['suggested_day' => 'Monday', 'suggested_start' => '09:30', 'suggested_end' => '10:30'])->json('id');
        $this->accept($id)->assertOk();
        $this->assertClassAt('Monday', '09:30:00', '10:30:00');
    }

    public function test_the_page_is_warned_of_an_open_draft(): void
    {
        $id = $this->ask()->json('id');
        $this->assertNull($this->review($id)['open_draft_id']);
        $draft = TimetableDraft::create(['department_id' => $this->users['coordinator']->department_id, 'status' => 'draft', 'base_fingerprint' => 'x']);
        $this->assertSame($draft->id, $this->review($id)['open_draft_id']);
    }

    // ------------------------------------------------------------ rejecting

    public function test_rejecting_needs_a_note_and_tells_only_the_teacher(): void
    {
        $id = $this->ask()->json('id');
        $this->reject($id, null)->assertUnprocessable();
        $this->reject($id, '   ')->assertUnprocessable();

        $this->reject($id, 'Try Friday')->assertOk()->assertJson(['status' => 'rejected', 'decision_note' => 'Try Friday']);

        $this->assertClassAt('Monday', '09:00:00', '10:00:00');
        $this->assertSame(['Your request to move SE-1 for BSSE-5A on Monday 09:00-10:00 in R-1 was rejected: Try Friday'], $this->notes('teacher'));
        $this->assertSame([], [...$this->notes('student'), ...$this->notes('hod')]);
        $this->accept($id)->assertConflict();
    }

    // ------------------------------------------------------------ who, and old requests

    public function test_only_the_departments_coordinator_or_an_admin_decides(): void
    {
        $id = $this->ask()->json('id');
        foreach (['teacher', 'hod', 'student', 'coordinator_cs'] as $who) {
            $this->accept($id, [], $who)->assertForbidden();
            $this->reject($id, 'No', $who)->assertForbidden();
        }
        $this->accept($id, [], 'admin')->assertOk();
    }

    public function test_each_user_lists_what_is_theirs(): void
    {
        $id = $this->ask()->json('id');
        foreach (['teacher' => [$id], 'coordinator' => [$id], 'admin' => [$id], 'teacher2' => [], 'coordinator_cs' => []] as $who => $ids) {
            $this->assertSame($ids, $this->asUser($this->users[$who])->getJson(self::URL)->assertOk()->json('*.id'), $who);
        }
        $this->asUser($this->users['student'])->getJson(self::URL)->assertForbidden();
        // the HOD doesn't decide, so gets no clash information
        $this->asUser($this->users['hod'])->getJson(self::URL)->assertJsonPath('0.review', null);
    }

    public function test_an_old_one_date_request_cannot_move_a_class(): void
    {
        $old = TeacherExemptionRequest::create(['teacher_id' => $this->entries['mine']->teacher_id, 'timetable_entry_id' => $this->entries['mine']->id,
            'class_date' => '2026-12-28', 'reason' => 'Conference', 'status' => 'pending']);
        $this->asUser($this->users['coordinator'])->getJson(self::URL)->assertOk()
            ->assertJsonPath('0.class_date', '2026-12-28')->assertJsonPath('0.suggested_day', null)->assertJsonPath('0.review', null);

        $this->accept($old->id)->assertConflict();
        $this->assertClassAt('Monday', '09:00:00', '10:00:00');
        $this->ask()->assertCreated();          // it doesn't block a new request
        $this->reject($old->id)->assertOk();    // and can be cleared
    }

    public function test_a_class_given_to_another_teacher_is_not_moved(): void
    {
        $id = $this->ask()->json('id');
        $this->entries['mine']->update(['teacher_id' => $this->entries['theirs']->teacher_id]);
        $this->accept($id)->assertConflict();
        $this->assertClassAt('Monday', '09:00:00', '10:00:00');
    }

    // ------------------------------------------------------------ helpers

    private function ask(array $change = [], string $who = 'teacher'): TestResponse
    {
        return $this->asUser($this->users[$who])->postJson(self::URL, [
            'timetable_entry_id' => $this->entries['mine']->id, 'suggested_day' => 'Thursday',
            'suggested_start' => '14:00', 'suggested_end' => '15:00', 'reason' => 'I have a lab on Monday', ...$change]);
    }

    private function accept(int $id, array $body = [], string $who = 'coordinator'): TestResponse
    {
        return $this->asUser($this->users[$who])->postJson(self::URL."/$id/approve", $body);
    }

    private function reject(int $id, ?string $note = 'No', string $who = 'coordinator'): TestResponse
    {
        return $this->asUser($this->users[$who])->postJson(self::URL."/$id/reject", ['decision_note' => $note]);
    }

    /** What the coordinator's page is told about this request now. */
    private function review(int $id): array
    {
        return collect($this->asUser($this->users['coordinator'])->getJson(self::URL)->assertOk()->json())->firstWhere('id', $id)['review'];
    }

    private function room(string $name, array $more = []): Room
    {
        return Room::factory()->create(['name' => $name, 'capacity' => 50, 'room_type' => 'lecture', 'department_id' => null, ...$more]);
    }

    /** Another class at the asked time (14:30-15:30) sharing only the section, teacher or room with the class asked about. */
    private function busy(string $shares, string $day): TimetableEntry
    {
        $key = $shares.'_id';

        return TimetableEntry::factory()->create([
            'section_id' => Section::factory()->create()->id, 'teacher_id' => Teacher::factory()->create()->id,
            'room_id' => Room::factory()->create(['room_type' => 'lecture', 'capacity' => 10])->id,
            'day_of_week' => $day, 'start_time' => '14:30:00', 'end_time' => '15:30:00',
            $key => $this->entries['mine']->$key,
        ]);
    }

    private function assertClassAt(string $day, string $start, string $end, ?int $roomId = null): void
    {
        $e = $this->entries['mine']->fresh();
        $this->assertSame([$day, $start, $end, $roomId ?? $this->room->id], [$e->day_of_week, $e->start_time, $e->end_time, $e->room_id]);
    }

    /** @return list<string> */
    private function notes(string $who): array
    {
        return Notification::where('user_id', $this->users[$who]->id)->orderBy('id')->pluck('message')->all();
    }
}
