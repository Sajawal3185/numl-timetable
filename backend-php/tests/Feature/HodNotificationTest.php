<?php

namespace Tests\Feature;

use App\Models\Course;
use App\Models\Department;
use App\Models\Notification;
use App\Models\Room;
use App\Models\Section;
use App\Models\Teacher;
use App\Models\TimetableEntry;
use App\Models\User;
use Tests\TestCase;

/**
 * The HOD hears about a swap or a makeup class only once it has really
 * happened (web_hod.docx R41-R44): an approved swap, a scheduled makeup. Not
 * a request, an acceptance, a decline, a rejection, a cancel or a refused
 * approval. As a teacher in a swap or makeup themselves, they get the
 * teacher's message (R45), not a second one.
 *
 * SE: Dr. Tariq (Monday), Ms. Other (Tuesday), the HOD Ms. Sara (Wednesday);
 * CS: Dr. Usman (Thursday). Coordinators decide.
 */
class HodNotificationTest extends TestCase
{
    /** @var array<string, User> */
    private array $u;

    /** @var array<string, TimetableEntry> */
    private array $e;

    /** @var array<string, Teacher> */
    private array $t;

    private Section $secSe;

    private Course $course;

    protected function setUp(): void
    {
        parent::setUp();

        $se = Department::factory()->create(['code' => 'SE']);
        $cs = Department::factory()->create(['code' => 'CS']);
        $this->u = [
            'tariq' => User::factory()->role('teacher')->create(['name' => 'Dr. Tariq', 'department_id' => $se->id]),
            'other' => User::factory()->role('teacher')->create(['name' => 'Ms. Other', 'department_id' => $se->id]),
            'hod' => User::factory()->role('hod')->create(['name' => 'Ms. Sara', 'department_id' => $se->id]),
            'coordinator' => User::factory()->role('coordinator')->create(['department_id' => $se->id]),
            'usman' => User::factory()->role('teacher')->create(['name' => 'Dr. Usman', 'department_id' => $cs->id]),
            'hod_cs' => User::factory()->role('hod')->create(['name' => 'Dr. Hina', 'department_id' => $cs->id]),
            'admin' => User::factory()->role('admin')->create(),
        ];
        $this->course = Course::factory()->create(['code' => 'SE301', 'department_id' => $se->id, 'is_lab' => false]);
        $this->secSe = Section::factory()->create(['name' => 'BSSE-5A', 'department_id' => $se->id, 'student_count' => 30]);
        $secCs = Section::factory()->create(['name' => 'BSCS-3A', 'department_id' => $cs->id, 'student_count' => 30]);
        foreach (['tariq' => ['Monday', $se], 'other' => ['Tuesday', $se], 'hod' => ['Wednesday', $se], 'usman' => ['Thursday', $cs]] as $who => [$day, $dept]) {
            $this->t[$who] = Teacher::factory()->create(['user_id' => $this->u[$who]->id, 'name' => $this->u[$who]->name, 'department_id' => $dept->id]);
            $section = $who === 'usman' ? $secCs : Section::factory()->create(['department_id' => $se->id]);
            $this->e[$who] = TimetableEntry::factory()->create([
                'section_id' => $section->id, 'course_id' => $this->course->id, 'teacher_id' => $this->t[$who]->id,
                'room_id' => Room::factory()->create(['capacity' => 50])->id, 'day_of_week' => $day,
                'start_time' => '09:00:00', 'end_time' => '10:00:00',
            ]);
        }
    }

    // ------------------------------------------------------------ swaps (R41, R43)

    public function test_the_hod_is_told_once_when_a_swap_is_approved(): void
    {
        $id = $this->swapRequest('tariq', 'other');
        $this->accept('other', $id);
        $this->assertSame([], $this->hodNotes('hod'));   // nothing on request or acceptance

        $this->asUser($this->u['coordinator'])->postJson("/api/swap-requests/$id/approve")->assertOk();

        $this->assertSame([['swap_approved', 'Dr. Tariq swapped a class with Ms. Other: SE301, Monday 09:00-10:00 and SE301, Tuesday 09:00-10:00.']],
            $this->hodNotes('hod'));
        $this->assertSame([], $this->hodNotes('hod_cs'));   // not their department
    }

    public function test_both_departments_hods_hear_of_a_swap_across_departments(): void
    {
        $id = $this->swapRequest('tariq', 'usman');
        $this->accept('usman', $id);
        $this->asUser($this->u['coordinator'])->postJson("/api/swap-requests/$id/approve")->assertOk();

        $this->assertCount(1, $this->hodNotes('hod'));
        $this->assertCount(1, $this->hodNotes('hod_cs'));
    }

    public function test_a_hod_in_the_swap_gets_the_teachers_message_only(): void   // R45
    {
        $id = $this->swapRequest('tariq', 'hod');
        $this->accept('hod', $id);
        $this->asUser($this->u['coordinator'])->postJson("/api/swap-requests/$id/approve")->assertOk();

        $approved = Notification::where('user_id', $this->u['hod']->id)->where('type', 'swap_approved')->get();
        $this->assertCount(1, $approved);
        $this->assertStringStartsWith("Swap request #$id was approved", $approved->first()->message);
    }

    public function test_no_hod_notification_on_a_decline_reject_cancel_or_refused_approval(): void   // R43
    {
        $declined = $this->swapRequest('tariq', 'other');
        $this->asUser($this->u['other'])->postJson("/api/swap-requests/$declined/decline")->assertOk();

        $rejected = $this->swapRequest('tariq', 'other');
        $this->asUser($this->u['coordinator'])->postJson("/api/swap-requests/$rejected/reject", ['note' => 'no'])->assertOk();

        $cancelled = $this->swapRequest('tariq', 'other');
        $this->asUser($this->u['tariq'])->postJson("/api/swap-requests/$cancelled/cancel")->assertOk();

        // an approval that fails: the room becomes busy before the decision
        $failing = $this->swapRequest('tariq', 'other');
        $this->accept('other', $failing);
        TimetableEntry::factory()->create(['section_id' => Section::factory()->create()->id, 'course_id' => $this->course->id,
            'teacher_id' => Teacher::factory()->create()->id, 'room_id' => $this->e['tariq']->room_id,
            'day_of_week' => 'Tuesday', 'start_time' => '09:00:00', 'end_time' => '10:00:00']);
        $this->asUser($this->u['coordinator'])->postJson("/api/swap-requests/$failing/approve")->assertStatus(409);

        $this->assertSame([], $this->hodNotes('hod'));
    }

    // ------------------------------------------------------------ makeups (R42, R44)

    public function test_the_hod_is_told_when_a_makeup_is_scheduled(): void
    {
        // a coordinator's direct booking
        $this->asUser($this->u['coordinator'])->postJson('/api/makeup', $this->makeup('tariq'))->assertCreated();
        // and an approved request
        $id = $this->asUser($this->u['other'])->postJson('/api/makeup', $this->makeup('other', ['day_of_week' => 'Friday']))->json('id');
        $this->assertCount(1, $this->hodNotes('hod'));   // the request itself: nothing (R44)
        $this->asUser($this->u['coordinator'])->postJson("/api/makeup/$id/approve")->assertOk();

        $this->assertSame([
            ['makeup_added', 'Dr. Tariq has a makeup class: SE301 for BSSE-5A on Tuesday 11:00-12:00.'],
            ['makeup_added', 'Ms. Other has a makeup class: SE301 for BSSE-5A on Friday 11:00-12:00.'],
        ], $this->hodNotes('hod'));
        $this->assertSame([], $this->hodNotes('hod_cs'));
    }

    public function test_no_hod_notification_on_a_makeup_request_rejection_or_refusal(): void   // R44
    {
        $id = $this->asUser($this->u['tariq'])->postJson('/api/makeup', $this->makeup('tariq'))->json('id');
        $this->asUser($this->u['coordinator'])->postJson("/api/makeup/$id/reject", ['note' => 'no'])->assertOk();
        $this->asUser($this->u['coordinator'])->postJson('/api/makeup', $this->makeup('tariq'))->assertCreated();
        Notification::where('user_id', $this->u['hod']->id)->delete();
        // the same slot again: refused
        $this->asUser($this->u['coordinator'])->postJson('/api/makeup', $this->makeup('tariq'))->assertStatus(409);

        $this->assertSame([], $this->hodNotes('hod'));
    }

    public function test_the_hods_own_makeup_tells_them_once(): void
    {
        $id = $this->asUser($this->u['hod'])->postJson('/api/makeup', $this->makeup('hod'))->json('id');
        $this->asUser($this->u['coordinator'])->postJson("/api/makeup/$id/approve")->assertOk();

        $mine = $this->hodNotes('hod');
        $this->assertCount(1, $mine);
        $this->assertStringStartsWith('Makeup class added', $mine[0][1]);
    }

    // ------------------------------------------------------------ helpers

    /** @return list<array{string, string}> [type, message] the user received, oldest first */
    private function hodNotes(string $who): array
    {
        return Notification::where('user_id', $this->u[$who]->id)->orderBy('id')->get()
            ->map(fn ($n) => [$n->type, $n->message])->all();
    }

    private function swapRequest(string $who, string $with): int
    {
        return $this->asUser($this->u[$who])->postJson('/api/swap-requests',
            ['entry_id' => $this->e[$who]->id, 'target_entry_id' => $this->e[$with]->id])->assertCreated()->json('id');
    }

    private function accept(string $who, int $id): void
    {
        $this->asUser($this->u[$who])->postJson("/api/swap-requests/$id/accept")->assertOk();
    }

    private function makeup(string $teacher, array $changes = []): array
    {
        return ['course_id' => $this->course->id, 'section_id' => $this->secSe->id, 'teacher_id' => $this->t[$teacher]->id,
            'room_id' => Room::factory()->create(['capacity' => 50])->id, 'day_of_week' => 'Tuesday',
            'start_time' => '11:00', 'end_time' => '12:00', ...$changes];
    }
}
