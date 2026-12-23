<?php

namespace Tests\Feature;

use App\Models\Course;
use App\Models\Department;
use App\Models\Notification;
use App\Models\Room;
use App\Models\Section;
use App\Models\SwapRequest;
use App\Models\Teacher;
use App\Models\TimetableEntry;
use App\Models\User;
use App\Support\Roles;
use Illuminate\Testing\TestResponse;
use Tests\TestCase;

/**
 * The swap flow of web_hod.docx (R33-R36, R45) and the answers of 18 Dec:
 *   Q4a  the other class's teacher has no account: the coordinator decides alone
 *   Q4b  a decline by the other teacher ends the request
 *   Q4c  the coordinator may reject before the other teacher accepts
 *   Q6   coordinators teach; a swap the coordinator is part of is decided by the HOD
 *   Q9   students are not told about swap requests (only about an approved swap)
 *
 * SE, every class clash-free with every other (own room, own section, own day):
 *   eT   Dr. Tariq (teacher)       Monday 09-10
 *   eO   Ms. Other (teacher)       Tuesday 09-10
 *   eH   Ms. Sara (HOD)            Wednesday 09-10
 *   eC   Mr. Kamran (coordinator)  Thursday 09-10
 *   eN   Mr. Noacc (no account)    Friday 09-10
 */
class SwapFlowTest extends TestCase
{
    /** @var array<string, User> */
    private array $u;

    /** @var array<string, TimetableEntry> */
    private array $e;

    private Department $se;

    protected function setUp(): void
    {
        parent::setUp();

        $this->se = Department::factory()->create(['name' => 'Software Engineering', 'code' => 'SE']);
        $cs = Department::factory()->create(['name' => 'Computer Science', 'code' => 'CS']);
        $se = $this->se->id;
        $this->u = [
            'tariq' => User::factory()->role('teacher')->create(['name' => 'Dr. Tariq', 'department_id' => $se]),
            'other' => User::factory()->role('teacher')->create(['name' => 'Ms. Other', 'department_id' => $se]),
            'hod' => User::factory()->role('hod')->create(['name' => 'Ms. Sara', 'department_id' => $se]),
            'coordinator' => User::factory()->role('coordinator')->create(['name' => 'Mr. Kamran', 'department_id' => $se]),
            'hod_cs' => User::factory()->role('hod')->create(['department_id' => $cs->id]),
            'coordinator_cs' => User::factory()->role('coordinator')->create(['department_id' => $cs->id]),
            'admin' => User::factory()->role('admin')->create(),
        ];
        $days = ['tariq' => 'Monday', 'other' => 'Tuesday', 'hod' => 'Wednesday', 'coordinator' => 'Thursday'];
        $course = Course::factory()->create(['code' => 'SE301', 'department_id' => $se]);
        foreach ($days as $who => $day) {
            $teacher = Teacher::factory()->create(['user_id' => $this->u[$who]->id, 'name' => $this->u[$who]->name, 'department_id' => $se]);
            $this->e[$who] = $this->entry($teacher, $course, $day);
        }
        $noAccount = Teacher::factory()->create(['user_id' => null, 'name' => 'Mr. Noacc', 'department_id' => $se]);
        $this->e['noacc'] = $this->entry($noAccount, $course, 'Friday');
        $this->u['student'] = User::factory()->role('student')->create(['section_id' => $this->e['tariq']->section_id]);
    }

    // ------------------------------------------------------------ who may request (R33, Q6)

    public function test_hod_requests_a_swap_of_own_class(): void
    {
        $r = $this->request('hod', 'hod', 'other')->assertCreated();
        $this->assertSame([$this->e['hod']->teacher_id, 'pending', 'awaiting_teacher'],
            [$r->json('requester_teacher_id'), $r->json('status'), $r->json('stage')]);
        // only their own classes, like any teacher
        $this->request('hod', 'tariq', 'other')->assertForbidden()
            ->assertExactJson(['detail' => 'You can only request swaps for your own classes']);
    }

    public function test_coordinator_requests_a_swap_of_own_class(): void
    {
        $this->request('coordinator', 'coordinator', 'other')->assertCreated()->assertJsonPath('stage', 'awaiting_teacher');
        $this->request('coordinator', 'tariq', 'hod')->assertForbidden();
    }

    public function test_students_and_admins_request_no_swap(): void
    {
        $this->request('student', 'tariq', 'other')->assertForbidden()->assertExactJson(['detail' => Roles::DENIED]);
        $this->request('admin', 'tariq', 'other')->assertForbidden()->assertExactJson(['detail' => Roles::DENIED]);
        $this->assertSame(0, SwapRequest::count());
    }

    // ------------------------------------------------------------ the other teacher (R35, Q4)

    public function test_other_teacher_accepts_then_the_coordinator_approves(): void
    {
        $id = $this->request('tariq', 'tariq', 'other')->json('id');

        // R35: not before the other teacher accepts
        $this->as('coordinator')->postJson("/api/swap-requests/$id/approve")->assertStatus(409)
            ->assertExactJson(['detail' => 'Ms. Other has not accepted this swap yet']);
        // only the other class's teacher accepts
        foreach (['tariq', 'hod', 'coordinator'] as $who) {
            $this->as($who)->postJson("/api/swap-requests/$id/accept")->assertForbidden()
                ->assertExactJson(['detail' => 'Only the teacher of the other class can accept or decline this swap']);
        }
        $this->as('student')->postJson("/api/swap-requests/$id/accept")->assertForbidden()->assertExactJson(['detail' => Roles::DENIED]);

        $r = $this->as('other')->postJson("/api/swap-requests/$id/accept")->assertOk();
        $this->assertSame(['pending', 'awaiting_approval', 'coordinator'], [$r->json('status'), $r->json('stage'), $r->json('decider')]);
        $this->assertNotNull($r->json('target_accepted_at'));
        $this->as('other')->postJson("/api/swap-requests/$id/accept")->assertStatus(409)
            ->assertExactJson(['detail' => 'You have already accepted this swap']);
        $this->assertSame('Monday', $this->e['tariq']->fresh()->day_of_week);   // accepting moves nothing

        $this->as('coordinator')->postJson("/api/swap-requests/$id/approve")->assertOk()->assertJsonPath('stage', 'approved');
        $this->assertSame(['Tuesday', 'Monday'], [$this->e['tariq']->fresh()->day_of_week, $this->e['other']->fresh()->day_of_week]);
    }

    public function test_a_decline_ends_the_request(): void   // Q4b
    {
        $id = $this->request('tariq', 'tariq', 'other')->json('id');
        Notification::query()->delete();

        $this->as('tariq')->postJson("/api/swap-requests/$id/decline")->assertForbidden();
        $r = $this->as('other')->postJson("/api/swap-requests/$id/decline", ['note' => ' Busy that day '])->assertOk();
        $this->assertSame(['rejected', 'declined', 'Busy that day', $this->u['other']->id],
            [$r->json('status'), $r->json('stage'), $r->json('decision_note'), $r->json('decided_by')]);
        $this->assertNotNull($r->json('target_declined_at'));

        $this->as('coordinator')->postJson("/api/swap-requests/$id/approve")->assertStatus(409)
            ->assertExactJson(['detail' => 'Swap request is already rejected']);
        $this->as('other')->postJson("/api/swap-requests/$id/accept")->assertStatus(409);
        $this->assertSame('Monday', $this->e['tariq']->fresh()->day_of_week);
        // the requester is told, by name; nobody else
        $this->assertSame([[$this->u['tariq']->id, 'swap_rejected']], Notification::get(['user_id', 'type'])->map(fn ($n) => [$n->user_id, $n->type])->all());
        $this->assertStringContainsString('Ms. Other declined', Notification::first()->message);
        $this->request('tariq', 'tariq', 'other')->assertCreated();   // the classes are free again
    }

    public function test_the_coordinator_may_reject_before_acceptance(): void   // Q4c
    {
        $id = $this->request('tariq', 'tariq', 'other')->json('id');

        $this->as('coordinator')->postJson("/api/swap-requests/$id/reject", ['note' => 'Exams that week'])->assertOk()
            ->assertJsonPath('stage', 'rejected');
        $this->as('other')->postJson("/api/swap-requests/$id/accept")->assertStatus(409)
            ->assertExactJson(['detail' => 'Swap request is already rejected']);
    }

    public function test_no_account_on_the_other_class_means_the_coordinator_decides_alone(): void   // Q4a
    {
        $r = $this->request('tariq', 'tariq', 'noacc')->assertCreated();
        $this->assertSame('awaiting_approval', $r->json('stage'));
        $this->as('other')->postJson('/api/swap-requests/'.$r->json('id').'/accept')->assertForbidden();
        $this->as('coordinator')->postJson('/api/swap-requests/'.$r->json('id').'/approve')->assertOk()->assertJsonPath('stage', 'approved');
    }

    public function test_an_accept_by_a_teacher_who_no_longer_teaches_the_class_does_not_count(): void
    {
        $id = $this->request('tariq', 'tariq', 'other')->json('id');
        $this->as('other')->postJson("/api/swap-requests/$id/accept")->assertOk();
        // the other class is given to the HOD after Ms. Other accepted
        $this->e['other']->update(['teacher_id' => $this->e['hod']->teacher_id]);

        $this->as('coordinator')->postJson("/api/swap-requests/$id/approve")->assertStatus(409)
            ->assertExactJson(['detail' => 'Ms. Sara has not accepted this swap yet']);
        $this->assertSame('awaiting_teacher', $this->as('tariq')->getJson('/api/swap-requests?scope=mine')->json('0.stage'));
        $this->as('hod')->postJson("/api/swap-requests/$id/accept")->assertOk();
        $this->as('coordinator')->postJson("/api/swap-requests/$id/approve")->assertOk();
    }

    // ------------------------------------------------------------ who decides (R34, R36, Q5, Q6)

    public function test_the_hods_own_swap_is_decided_by_the_coordinator(): void   // R36
    {
        $id = $this->request('hod', 'hod', 'other')->json('id');
        $this->as('other')->postJson("/api/swap-requests/$id/accept")->assertOk();

        $this->as('hod')->postJson("/api/swap-requests/$id/approve")->assertForbidden()
            ->assertExactJson(['detail' => 'You may not decide this swap request']);
        $this->as('coordinator_cs')->postJson("/api/swap-requests/$id/approve")->assertForbidden();
        $this->as('coordinator')->postJson("/api/swap-requests/$id/approve")->assertOk();
    }

    public function test_the_coordinators_own_swap_is_decided_by_the_hod(): void   // Q6
    {
        $id = $this->request('coordinator', 'coordinator', 'other')->json('id');
        $this->as('other')->postJson("/api/swap-requests/$id/accept")->assertOk()->assertJsonPath('decider', 'hod');

        $this->as('coordinator')->postJson("/api/swap-requests/$id/approve")->assertForbidden()
            ->assertExactJson(['detail' => 'You may not decide this swap request']);
        $this->as('hod_cs')->postJson("/api/swap-requests/$id/approve")->assertForbidden();
        $this->as('hod')->postJson("/api/swap-requests/$id/approve")->assertOk()->assertJsonPath('decided_by', $this->u['hod']->id);
    }

    public function test_the_hod_decides_no_swap_the_coordinator_is_not_part_of(): void   // R34
    {
        $id = $this->request('tariq', 'tariq', 'other')->json('id');
        $this->as('other')->postJson("/api/swap-requests/$id/accept")->assertOk();

        $this->as('hod')->postJson("/api/swap-requests/$id/approve")->assertForbidden()
            ->assertExactJson(['detail' => 'You may not decide this swap request']);
        $this->as('hod')->postJson("/api/swap-requests/$id/reject", ['note' => 'no'])->assertForbidden();
        $this->assertSame('pending', SwapRequest::find($id)->status);
    }

    public function test_a_swap_with_the_coordinators_class_is_decided_by_the_hod(): void   // Q6: their own swap either way
    {
        $id = $this->request('tariq', 'tariq', 'coordinator')->json('id');
        $this->as('coordinator')->postJson("/api/swap-requests/$id/accept")->assertOk();

        $this->as('coordinator')->postJson("/api/swap-requests/$id/approve")->assertForbidden();
        $this->as('hod')->postJson("/api/swap-requests/$id/approve")->assertOk();
    }

    public function test_a_swap_between_the_coordinator_and_the_hod_is_an_admins(): void
    {
        // both are part of it, so neither decides (nobody decides their own)
        $id = $this->request('coordinator', 'coordinator', 'hod')->json('id');
        $this->as('hod')->postJson("/api/swap-requests/$id/accept")->assertOk()->assertJsonPath('decider', 'admin');

        $this->as('hod')->postJson("/api/swap-requests/$id/approve")->assertForbidden();
        $this->as('coordinator')->postJson("/api/swap-requests/$id/approve")->assertForbidden();
        $this->as('hod')->getJson('/api/swap-requests?scope=to_decide')->assertExactJson([]);
        $this->as('admin')->postJson("/api/swap-requests/$id/approve")->assertOk();
    }

    public function test_an_admin_decides_any_swap(): void   // Q5
    {
        $id = $this->request('coordinator', 'coordinator', 'other')->json('id');
        $this->as('other')->postJson("/api/swap-requests/$id/accept")->assertOk();
        $this->as('admin')->postJson("/api/swap-requests/$id/approve")->assertOk();
    }

    public function test_teachers_and_students_decide_nothing(): void
    {
        $id = $this->request('tariq', 'tariq', 'other')->json('id');
        foreach (['other', 'student'] as $who) {
            $this->as($who)->postJson("/api/swap-requests/$id/approve")->assertForbidden()->assertExactJson(['detail' => Roles::DENIED]);
            $this->as($who)->postJson("/api/swap-requests/$id/reject", ['note' => 'no'])->assertForbidden()->assertExactJson(['detail' => Roles::DENIED]);
        }
    }

    public function test_a_removed_coordinators_old_token_decides_nothing(): void
    {
        $id = $this->request('tariq', 'tariq', 'noacc')->json('id');
        $token = $this->tokenFor($this->u['coordinator']);
        $this->u['coordinator']->forceFill(['role' => 'teacher'])->save();
        $this->app['auth']->forgetGuards();

        $this->withToken($token)->postJson("/api/swap-requests/$id/approve")->assertForbidden()->assertExactJson(['detail' => Roles::DENIED]);
        $this->assertSame('pending', SwapRequest::find($id)->status);
    }

    public function test_the_hod_cancels_their_own_request(): void
    {
        $id = $this->request('hod', 'hod', 'other')->json('id');
        $this->as('coordinator')->postJson("/api/swap-requests/$id/cancel")->assertForbidden()
            ->assertExactJson(['detail' => 'Only the requester can cancel this swap request']);
        $this->as('hod')->postJson("/api/swap-requests/$id/cancel")->assertOk()->assertJsonPath('stage', 'cancelled');
    }

    // ------------------------------------------------------------ notifications (R45, Q9)

    public function test_a_request_tells_the_other_teacher_by_name_and_nobody_else(): void
    {
        $this->request('tariq', 'tariq', 'hod')->assertCreated();   // the HOD as the other teacher (R45)

        $sent = Notification::all();
        $this->assertSame([[$this->u['hod']->id, 'swap_requested']], $sent->map(fn ($n) => [$n->user_id, $n->type])->all());
        $this->assertSame('Dr. Tariq wants to swap their SE301 class on Monday 09:00-10:00 with your SE301 class on Wednesday 09:00-10:00. Accept or decline it on Swap Requests.',
            $sent->first()->message);
    }

    public function test_a_request_to_a_class_with_no_account_tells_nobody(): void
    {
        $this->request('tariq', 'tariq', 'noacc')->assertCreated();
        $this->assertSame(0, Notification::count());
    }

    public function test_an_acceptance_tells_the_requester(): void
    {
        $id = $this->request('coordinator', 'coordinator', 'other')->json('id');
        Notification::query()->delete();
        $this->as('other')->postJson("/api/swap-requests/$id/accept")->assertOk();

        $sent = Notification::all();
        $this->assertSame([[$this->u['coordinator']->id, 'swap_requested']], $sent->map(fn ($n) => [$n->user_id, $n->type])->all());
        $this->assertSame("Ms. Other accepted your swap request #$id. It now waits for the HOD's approval.", $sent->first()->message);
    }

    public function test_a_rejection_tells_the_two_teachers_not_the_students(): void   // Q9
    {
        $id = $this->request('tariq', 'tariq', 'other')->json('id');
        Notification::query()->delete();
        $this->as('coordinator')->postJson("/api/swap-requests/$id/reject", ['note' => 'no'])->assertOk();

        $this->assertEqualsCanonicalizing([$this->u['tariq']->id, $this->u['other']->id], Notification::pluck('user_id')->all());
    }

    // ------------------------------------------------------------ lists

    public function test_lists_by_scope(): void
    {
        $byTariq = $this->request('tariq', 'tariq', 'hod')->json('id');
        $byCoordinator = $this->request('coordinator', 'coordinator', 'other')->json('id');

        $ids = fn (string $who, string $q = '') => array_column($this->as($who)->getJson('/api/swap-requests'.$q)->assertOk()->json(), 'id');
        $this->assertSame([$byTariq], $ids('tariq', '?scope=mine'));
        $this->assertSame([$byTariq], $ids('hod', '?scope=to_me'));
        $this->assertSame([$byCoordinator], $ids('other', '?scope=to_me'));
        $this->assertSame([$byCoordinator], $ids('coordinator', '?scope=mine'));
        $this->assertSame([], $ids('tariq', '?scope=to_me'));
        $this->assertSame([], $ids('hod', '?scope=mine'));
        // what each may decide (and the default for deciders)
        $this->assertSame([$byTariq], $ids('coordinator', '?scope=to_decide'));
        $this->assertSame([$byTariq], $ids('coordinator'));
        $this->assertSame([$byCoordinator], $ids('hod', '?scope=to_decide'));
        $this->assertSame([$byCoordinator], $ids('hod'));
        $this->assertSame([], $ids('coordinator_cs'));
        $this->assertSame([], $ids('hod_cs'));
        $this->assertEqualsCanonicalizing([$byTariq, $byCoordinator], $ids('admin'));
        // a teacher's default stays their own requests
        $this->assertSame([$byTariq], $ids('tariq'));
        $this->as('tariq')->getJson('/api/swap-requests?scope=to_decide')->assertOk()->assertExactJson([]);
        $this->as('tariq')->getJson('/api/swap-requests?scope=everything')->assertStatus(422);
        $this->as('student')->getJson('/api/swap-requests')->assertForbidden();
    }

    // ------------------------------------------------------------ helpers

    private function entry(Teacher $teacher, Course $course, string $day): TimetableEntry
    {
        return TimetableEntry::factory()->create([
            'section_id' => Section::factory()->create(['department_id' => $this->se->id])->id,
            'course_id' => $course->id, 'teacher_id' => $teacher->id, 'room_id' => Room::factory()->create()->id,
            'day_of_week' => $day, 'start_time' => '09:00:00', 'end_time' => '10:00:00',
        ]);
    }

    private function as(string $who): static
    {
        return $this->asUser($this->u[$who]);
    }

    private function request(string $who, string $entry, string $target): TestResponse
    {
        return $this->as($who)->postJson('/api/swap-requests', ['entry_id' => $this->e[$entry]->id, 'target_entry_id' => $this->e[$target]->id]);
    }
}
