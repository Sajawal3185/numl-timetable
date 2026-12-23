<?php

namespace Tests\Feature;

use App\Models\Course;
use App\Models\Department;
use App\Models\MakeupClass;
use App\Models\Notification;
use App\Models\Room;
use App\Models\Section;
use App\Models\Teacher;
use App\Models\User;
use App\Support\Roles;
use Illuminate\Testing\TestResponse;
use Tests\TestCase;

/**
 * Makeup requests (web_hod.docx R37, R38, R53; answers of 18 Dec):
 *   Q11  a teacher's makeup needs the coordinator's approval
 *   Q6   coordinators teach; the coordinator's own makeup is approved by the HOD
 * A request holds no room; approval re-checks clashes and books it. The
 * coordinator (for their department's teachers) and an admin still book directly.
 */
class MakeupRequestTest extends TestCase
{
    /** @var array<string, User> */
    private array $u;

    /** @var array<string, Teacher> */
    private array $t;

    private Section $sec;

    private Course $course;

    private Room $room;

    protected function setUp(): void
    {
        parent::setUp();

        $se = Department::factory()->create(['code' => 'SE']);
        $cs = Department::factory()->create(['code' => 'CS']);
        $this->u = [
            'ali' => User::factory()->role('teacher')->create(['name' => 'Dr. Ali', 'department_id' => $se->id]),
            'hod' => User::factory()->role('hod')->create(['name' => 'Ms. Sara', 'department_id' => $se->id]),
            'coordinator' => User::factory()->role('coordinator')->create(['name' => 'Mr. Kamran', 'department_id' => $se->id]),
            'hod_cs' => User::factory()->role('hod')->create(['department_id' => $cs->id]),
            'coordinator_cs' => User::factory()->role('coordinator')->create(['department_id' => $cs->id]),
            'admin' => User::factory()->role('admin')->create(),
        ];
        foreach (['ali', 'hod', 'coordinator'] as $who) {
            $this->t[$who] = Teacher::factory()->create(['name' => $this->u[$who]->name, 'department_id' => $se->id, 'user_id' => $this->u[$who]->id]);
        }
        $this->sec = Section::factory()->create(['name' => 'BSSE-5A', 'department_id' => $se->id, 'student_count' => 40]);
        $this->u['student'] = User::factory()->role('student')->create(['section_id' => $this->sec->id]);
        $this->course = Course::factory()->create(['code' => 'SE301', 'department_id' => $se->id, 'is_lab' => false]);
        $this->room = Room::factory()->create(['name' => 'R-101', 'capacity' => 50]);
    }

    // ------------------------------------------------------------ requesting (R37, R38, Q11)

    public function test_a_teachers_makeup_is_a_request_that_holds_no_room(): void
    {
        $r = $this->book('ali', 'ali')->assertCreated();
        $this->assertSame('requested', $r->json('status'));

        // not on any timetable, nobody told, the room still free
        $this->as('admin')->getJson('/api/makeup')->assertExactJson([]);
        $this->assertSame(0, Notification::count());
        $this->book('admin', 'hod')->assertCreated()->assertJsonPath('status', 'scheduled');   // same room and time
    }

    public function test_the_hod_requests_their_own_makeup(): void   // R37
    {
        $this->book('hod', 'hod')->assertCreated()->assertJsonPath('status', 'requested');
        // and books for nobody else (R39)
        $this->book('hod', 'ali')->assertForbidden()->assertExactJson(['detail' => 'You can only book makeup classes for yourself']);
    }

    public function test_the_coordinators_own_makeup_is_a_request_too(): void   // Q6
    {
        $this->book('coordinator', 'coordinator')->assertCreated()->assertJsonPath('status', 'requested');
    }

    public function test_the_coordinator_and_an_admin_still_book_directly(): void
    {
        $this->book('coordinator', 'ali')->assertCreated()->assertJsonPath('status', 'scheduled');
        $this->book('admin', 'hod', ['day_of_week' => 'Wednesday'])->assertCreated()->assertJsonPath('status', 'scheduled');
    }

    public function test_a_request_that_already_clashes_is_refused(): void
    {
        $this->book('coordinator', 'hod')->assertCreated();   // R-101, Tuesday 11-12 is taken
        $this->book('ali', 'ali')->assertStatus(409);
        $this->assertSame(1, MakeupClass::count());
    }

    // ------------------------------------------------------------ deciding (R38, Q6)

    public function test_the_coordinator_approves_a_teachers_request(): void
    {
        $id = $this->book('ali', 'ali')->json('id');

        foreach (['hod', 'coordinator_cs', 'hod_cs'] as $who) {
            $this->as($who)->postJson("/api/makeup/$id/approve")->assertForbidden()
                ->assertExactJson(['detail' => 'You may not decide this makeup request']);
        }
        foreach (['ali', 'student'] as $who) {
            $this->as($who)->postJson("/api/makeup/$id/approve")->assertForbidden()->assertExactJson(['detail' => Roles::DENIED]);
        }
        $r = $this->as('coordinator')->postJson("/api/makeup/$id/approve")->assertOk();
        $this->assertSame(['scheduled', $this->u['coordinator']->id], [$r->json('status'), $r->json('decided_by')]);
        $this->as('student')->getJson('/api/makeup')->assertJsonCount(1);   // on the section's timetable now
        // the teacher and the section's students are told now, not before; R42: and the department's HOD
        $this->assertEqualsCanonicalizing([$this->u['ali']->id, $this->u['student']->id, $this->u['hod']->id],
            Notification::where('type', 'makeup_added')->pluck('user_id')->all());
        $this->as('coordinator')->postJson("/api/makeup/$id/approve")->assertStatus(409)
            ->assertExactJson(['detail' => 'Makeup request is already scheduled']);
    }

    public function test_the_hod_approves_the_coordinators_own_request(): void   // Q6
    {
        $id = $this->book('coordinator', 'coordinator')->json('id');

        $this->as('coordinator')->postJson("/api/makeup/$id/approve")->assertForbidden();
        $this->as('hod_cs')->postJson("/api/makeup/$id/approve")->assertForbidden();
        $this->as('hod')->postJson("/api/makeup/$id/approve")->assertOk()->assertJsonPath('status', 'scheduled');
    }

    public function test_the_hods_own_request_is_the_coordinators(): void
    {
        $id = $this->book('hod', 'hod')->json('id');
        $this->as('hod')->postJson("/api/makeup/$id/approve")->assertForbidden();
        $this->as('coordinator')->postJson("/api/makeup/$id/approve")->assertOk();
    }

    public function test_an_admin_approves_any_request(): void
    {
        $id = $this->book('coordinator', 'coordinator')->json('id');
        $this->as('admin')->postJson("/api/makeup/$id/approve")->assertOk();
    }

    public function test_approval_rechecks_the_room(): void
    {
        $id = $this->book('ali', 'ali')->json('id');
        $this->book('admin', 'hod')->assertCreated();   // the same room and time, booked meanwhile

        $this->as('coordinator')->postJson("/api/makeup/$id/approve")->assertStatus(409);
        $this->assertSame('requested', MakeupClass::find($id)->status);
        $this->assertSame(0, Notification::where('related_id', $id)->count());
    }

    public function test_the_coordinator_rejects_with_a_note(): void
    {
        $id = $this->book('ali', 'ali')->json('id');

        $this->as('coordinator')->postJson("/api/makeup/$id/reject", [])->assertStatus(422);
        $r = $this->as('coordinator')->postJson("/api/makeup/$id/reject", ['note' => ' Exams that week '])->assertOk();
        $this->assertSame(['rejected', 'Exams that week'], [$r->json('status'), $r->json('decision_note')]);
        // the teacher is told; not the students, who never heard of it
        $sent = Notification::all();
        $this->assertSame([[$this->u['ali']->id, 'makeup_rejected']], $sent->map(fn ($n) => [$n->user_id, $n->type])->all());
        $this->assertStringContainsString('Exams that week', $sent->first()->message);
        $this->as('coordinator')->postJson("/api/makeup/$id/approve")->assertStatus(409);
    }

    public function test_the_teacher_cancels_their_request(): void
    {
        $id = $this->book('ali', 'ali')->json('id');

        $this->as('hod')->postJson("/api/makeup/$id/cancel")->assertForbidden()
            ->assertExactJson(['detail' => 'Only the teacher can cancel this makeup request']);
        $this->as('ali')->postJson("/api/makeup/$id/cancel")->assertOk()->assertJsonPath('status', 'cancelled');
        $this->as('coordinator')->postJson("/api/makeup/$id/approve")->assertStatus(409);
    }

    public function test_a_removed_coordinators_old_token_approves_nothing(): void
    {
        $id = $this->book('ali', 'ali')->json('id');
        $token = $this->tokenFor($this->u['coordinator']);
        $this->u['coordinator']->forceFill(['role' => 'teacher'])->save();
        $this->app['auth']->forgetGuards();

        $this->withToken($token)->postJson("/api/makeup/$id/approve")->assertForbidden()->assertExactJson(['detail' => Roles::DENIED]);
        $this->assertSame('requested', MakeupClass::find($id)->status);
    }

    // ------------------------------------------------------------ lists (R53)

    public function test_request_lists(): void
    {
        $byAli = $this->book('ali', 'ali')->json('id');
        $byCoordinator = $this->book('coordinator', 'coordinator', ['day_of_week' => 'Wednesday'])->json('id');
        $booked = $this->book('admin', 'hod', ['day_of_week' => 'Thursday'])->json('id');

        $ids = fn (string $who, string $scope) => array_column(
            $this->as($who)->getJson("/api/makeup/requests?scope=$scope")->assertOk()->json(), 'id');
        $this->assertSame([$byAli], $ids('ali', 'mine'));
        $this->assertSame([$byCoordinator], $ids('coordinator', 'mine'));
        $this->assertSame([$booked], $ids('hod', 'mine'));
        $this->assertSame([$byAli], $ids('coordinator', 'to_decide'));
        $this->assertSame([$byCoordinator], $ids('hod', 'to_decide'));
        $this->assertSame([], $ids('coordinator_cs', 'to_decide'));
        $this->assertSame([], $ids('ali', 'to_decide'));
        $this->assertEqualsCanonicalizing([$byAli, $byCoordinator], $ids('admin', 'to_decide'));
        $this->as('ali')->getJson('/api/makeup/requests?scope=all')->assertStatus(422);
        $this->as('student')->getJson('/api/makeup/requests?scope=mine')->assertForbidden();
    }

    // ------------------------------------------------------------ helpers

    private function as(string $who): static
    {
        return $this->asUser($this->u[$who]);
    }

    /** $who books (or asks) for $teacher's class: R-101, Tuesday 11:00-12:00 unless changed. */
    private function book(string $who, string $teacher, array $changes = []): TestResponse
    {
        return $this->as($who)->postJson('/api/makeup', [
            'course_id' => $this->course->id, 'section_id' => $this->sec->id, 'teacher_id' => $this->t[$teacher]->id,
            'room_id' => $this->room->id, 'day_of_week' => 'Tuesday', 'start_time' => '11:00', 'end_time' => '12:00', ...$changes,
        ]);
    }
}
