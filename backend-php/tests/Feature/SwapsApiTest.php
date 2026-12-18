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
use Illuminate\Testing\TestResponse;
use Tests\TestCase;

class SwapsApiTest extends TestCase
{
    /** @var array<string, User> */
    private array $users;

    /** @var array<string, TimetableEntry> */
    private array $e;

    private Section $secB;
    private Course $c2;
    private Teacher $t2;
    private Room $r2;

    protected function setUp(): void
    {
        parent::setUp();

        $se = Department::factory()->create(['name' => 'Software Engineering', 'code' => 'SE']);
        $cs = Department::factory()->create(['name' => 'Computer Science', 'code' => 'CS']);

        $this->users = [
            'teacher' => User::factory()->role('teacher')->create(['department_id' => $se->id]),
            'teacher2' => User::factory()->role('teacher')->create(['department_id' => $se->id]),
            'hod' => User::factory()->role('hod')->create(['department_id' => $se->id]),
            'hod_cs' => User::factory()->role('hod')->create(['department_id' => $cs->id]),
            'coordinator' => User::factory()->role('coordinator')->create(['department_id' => $se->id]),
            'coordinator_cs' => User::factory()->role('coordinator')->create(['department_id' => $cs->id]),
            'admin' => User::factory()->role('admin')->create(),
        ];

        $secA = Section::factory()->create(['name' => 'BSSE-5A', 'department_id' => $se->id]);
        $this->secB = Section::factory()->create(['name' => 'BSSE-5B', 'department_id' => $se->id]);

        $this->users['student'] = User::factory()->role('student')->create(['section_id' => $secA->id]);

        $c1 = Course::factory()->create(['code' => 'SE301', 'department_id' => $se->id]);
        $this->c2 = Course::factory()->create(['code' => 'SE302', 'department_id' => $se->id]);

        $t1 = Teacher::factory()->create([
            'user_id' => $this->users['teacher']->id,
            'department_id' => $se->id,
        ]);

        $this->t2 = Teacher::factory()->create([
            'user_id' => $this->users['teacher2']->id,
            'department_id' => $se->id,
        ]);

        // HOD also has a linked Teacher record for their own classes.
        $hodTeacher = Teacher::factory()->create([
            'user_id' => $this->users['hod']->id,
            'department_id' => $se->id,
        ]);

        $r1 = Room::factory()->create();
        $this->r2 = Room::factory()->create();

        $this->e = [
            'e1' => $this->entry($secA, $c1, $t1, $r1, 'Monday', 9, 10),
            'e2' => $this->entry($secA, $this->c2, $t1, $r1, 'Tuesday', 11, 12),
            'e3' => $this->entry($this->secB, $c1, $this->t2, $this->r2, 'Wednesday', 9, 10),
            'e4' => $this->entry($this->secB, $this->c2, $this->t2, $r1, 'Tuesday', 11, 12),
            'e5' => $this->entry($secA, $c1, $t1, $r1, 'Thursday', 9, 10),
            'e6' => $this->entry($this->secB, $c1, $this->t2, $this->r2, 'Friday', 9, 10),

            // HOD's own class.
            'e7' => $this->entry($secA, $c1, $hodTeacher, Room::factory()->create(), 'Monday', 13, 14),
        ];
    }

    // ------------------------------------------------------------ create

    public function test_teacher_creates_swap_for_own_class(): void
    {
        $r = $this->create(reason: 'Conference on Monday')->assertCreated();

        $this->assertSame('pending', $r->json('status'));
        $this->assertSame([], $r->json('warnings'));
        $this->assertSame(
            [$this->e['e1']->id, $this->e['e3']->id],
            [$r->json('entry_id'), $r->json('target_entry_id')]
        );
        $this->assertSame('Conference on Monday', $r->json('reason'));

        $this->assertEqualsCanonicalizing(
            [$this->users['teacher']->id, $this->users['teacher2']->id, $this->users['student']->id],
            Notification::pluck('user_id')->all(),
        );

        $this->assertSame(['swap_requested'], Notification::distinct()->pluck('type')->all());
    }

    public function test_hod_creates_swap_for_own_class(): void
    {
        $r = $this->create(who: 'hod', entry: 'e7', target: 'e6')->assertCreated();

        $this->assertSame('pending', $r->json('status'));
        $this->assertSame($this->e['e7']->teacher_id, $r->json('requester_teacher_id'));
    }

    public function test_created_request_has_every_field(): void
    {
        $body = $this->create()->json();

        $this->assertSame([
            'id', 'requester_teacher_id', 'entry_id', 'target_entry_id', 'status',
            'reason', 'decided_by', 'decided_at', 'decision_note', 'created_at', 'warnings',
        ], array_keys($body));

        $this->assertSame($this->e['e1']->teacher_id, $body['requester_teacher_id']);
        $this->assertMatchesRegularExpression('/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d$/', $body['created_at']);
    }

    public function test_create_permission_refusals(): void
    {
        $this->create(who: 'teacher2')->assertForbidden()
            ->assertExactJson(['detail' => 'You can only request swaps for your own classes']);

        $this->create(who: 'student')->assertForbidden();

        // HOD can submit, but only for their own class.
        $this->create(who: 'hod')->assertForbidden();
    }

    public function test_create_invalid_states(): void
    {
        $this->create(target: 'e1')->assertStatus(400)
            ->assertExactJson(['detail' => 'A class cannot be swapped with itself']);

        $this->asUser($this->users['teacher'])
            ->postJson('/api/swap-requests', [
                'entry_id' => $this->e['e1']->id,
                'target_entry_id' => 999,
            ])
            ->assertNotFound()
            ->assertExactJson(['detail' => 'Timetable entry not found']);

        $this->asUser($this->users['teacher'])
            ->postJson('/api/swap-requests', ['entry_id' => $this->e['e1']->id])
            ->assertStatus(422)
            ->assertJsonPath('detail.0.loc', ['body', 'target_entry_id']);

        $this->create()->assertCreated();
        $this->create()->assertStatus(409);

        $this->assertStringContainsString(
            'pending',
            $this->create(entry: 'e5', target: 'e3')->json('detail')
        );
    }

    public function test_create_rejects_swapping_two_sessions_of_the_same_class(): void
    {
        $r = $this->create(entry: 'e1', target: 'e5')->assertStatus(400);

        $this->assertStringContainsString('same course', $r->json('detail'));
    }

    public function test_create_rejects_two_classes_already_at_the_same_day_and_time(): void
    {
        $e8 = $this->entry(
            Section::factory()->create(['department_id' => $this->secB->department_id]),
            $this->c2,
            $this->t2,
            Room::factory()->create(),
            'Monday',
            9,
            10
        );

        $this->as('teacher')->postJson('/api/swap-requests', [
            'entry_id' => $this->e['e1']->id,
            'target_entry_id' => $e8->id,
        ])
            ->assertStatus(400)
            ->assertExactJson([
                'detail' => 'Both classes are already on the same day and time; swapping them changes nothing',
            ]);

        $this->assertSame(0, SwapRequest::count());
        $this->assertSame(0, Notification::count());
    }

    public function test_hard_clash_is_refused_with_conflict_list(): void
    {
        $detail = $this->create(entry: 'e1', target: 'e2')
            ->assertStatus(409)
            ->json('detail');

        $this->assertSame('Swap would cause scheduling conflicts', $detail['message']);

        $kinds = array_map(
            fn ($c) => [$c['type'], $c['entry_id'], $c['severity']],
            $detail['conflicts']
        );

        $this->assertContains(['room', $this->e['e4']->id, 'hard'], $kinds);
        $this->assertSame(
            ['type', 'entry_id', 'detail', 'severity'],
            array_keys($detail['conflicts'][0])
        );
        $this->assertSame(0, SwapRequest::count());
    }

    // ------------------------------------------------------------ approve

    public function test_hod_cannot_approve_swap_requests(): void
    {
        $sid = $this->create()->json('id');

        $this->as('hod')->postJson("/api/swap-requests/$sid/approve")
            ->assertForbidden();

        $this->assertSame('pending', SwapRequest::findOrFail($sid)->status);
        $this->assertSame('Monday', $this->e['e1']->fresh()->day_of_week);

        $this->as('coordinator')->postJson("/api/swap-requests/$sid/approve")
            ->assertOk()
            ->assertJsonPath('status', 'approved');
    }

    public function test_approve_permission_refusals(): void
    {
        $sid = $this->create()->json('id');

        $this->as('teacher')->postJson("/api/swap-requests/$sid/approve")
            ->assertForbidden();

        $this->as('hod')->postJson("/api/swap-requests/$sid/approve")
            ->assertForbidden();

        $this->as('hod')->postJson('/api/swap-requests/999/approve')
            ->assertForbidden();

        $this->as('coordinator_cs')->postJson("/api/swap-requests/$sid/approve")
            ->assertForbidden()
            ->assertExactJson(['detail' => 'You may not decide this swap request']);

        $this->assertSame('Monday', $this->e['e1']->fresh()->day_of_week);

        $this->as('admin')->postJson("/api/swap-requests/$sid/approve")
            ->assertOk();
    }

    public function test_the_departments_coordinator_decides_too(): void
    {
        $sid = $this->create()->json('id');

        $this->as('coordinator_cs')->postJson("/api/swap-requests/$sid/approve")
            ->assertForbidden()
            ->assertExactJson(['detail' => 'You may not decide this swap request']);

        $this->as('coordinator')->postJson("/api/swap-requests/$sid/approve")
            ->assertOk()
            ->assertJsonPath('status', 'approved');
    }

    public function test_the_departments_coordinator_rejects_too(): void
    {
        $sid = $this->create()->json('id');

        $this->as('coordinator_cs')->postJson("/api/swap-requests/$sid/reject", ['note' => 'no'])
            ->assertForbidden()
            ->assertExactJson(['detail' => 'You may not decide this swap request']);

        $this->as('coordinator')->postJson("/api/swap-requests/$sid/reject", ['note' => 'Room needed'])
            ->assertOk()
            ->assertJsonPath('status', 'rejected');

        $this->assertSame('Monday', $this->e['e1']->fresh()->day_of_week);
    }

    public function test_approve_rechecks_conflicts_at_decision_time(): void
    {
        $sid = $this->create()->json('id');

        $this->entry($this->secB, $this->c2, $this->t2, $this->r2, 'Monday', 9, 10);

        $r = $this->as('coordinator')->postJson("/api/swap-requests/$sid/approve")
            ->assertStatus(409);

        $this->assertContains('room', array_column($r->json('detail.conflicts'), 'type'));

        $this->assertSame(
            'pending',
            $this->as('coordinator')->getJson('/api/swap-requests')->json('0.status')
        );

        $this->assertSame('Monday', $this->e['e1']->fresh()->day_of_week);
        $this->assertSame(0, Notification::where('type', 'swap_approved')->count());
    }

    // ------------------------------------------------------------ reject / cancel

    public function test_reject_needs_a_note_and_leaves_timetable_alone(): void
    {
        $sid = $this->create()->json('id');

        $this->as('hod')->postJson("/api/swap-requests/$sid/reject", ['note' => 'no'])
            ->assertForbidden();

        $this->as('coordinator')->postJson("/api/swap-requests/$sid/reject", [])
            ->assertStatus(422);

        $this->as('coordinator')->postJson("/api/swap-requests/$sid/reject", ['note' => '   '])
            ->assertStatus(422);

        $this->as('coordinator_cs')->postJson("/api/swap-requests/$sid/reject", ['note' => 'no'])
            ->assertForbidden();

        $r = $this->as('coordinator')->postJson("/api/swap-requests/$sid/reject", [
            'note' => '  Room needed ',
        ])->assertOk();

        $this->assertSame(
            ['rejected', 'Room needed'],
            [$r->json('status'), $r->json('decision_note')]
        );

        $this->assertSame('Monday', $this->e['e1']->fresh()->day_of_week);
        $this->assertSame(3, Notification::where('type', 'swap_rejected')->count());

        $this->as('hod')->postJson("/api/swap-requests/$sid/approve")
            ->assertForbidden();
    }

    public function test_cancel_is_for_the_requester_while_pending(): void
    {
        $sid = $this->create()->json('id');

        $this->as('teacher2')->postJson("/api/swap-requests/$sid/cancel")
            ->assertForbidden()
            ->assertExactJson(['detail' => 'Only the requester can cancel this swap request']);

        $this->as('hod')->postJson("/api/swap-requests/$sid/cancel")
            ->assertForbidden()
            ->assertExactJson(['detail' => 'Only the requester can cancel this swap request']);

        $this->as('teacher')->postJson("/api/swap-requests/$sid/cancel")
            ->assertOk()
            ->assertJsonPath('status', 'cancelled');

        $this->as('teacher')->postJson("/api/swap-requests/$sid/cancel")
            ->assertStatus(409);

        $this->as('hod')->postJson("/api/swap-requests/$sid/approve")
            ->assertForbidden();

        $this->create()->assertCreated();
    }

    public function test_hod_can_cancel_own_pending_request(): void
    {
        $sid = $this->create(who: 'hod', entry: 'e7', target: 'e6')
            ->assertCreated()
            ->json('id');

        $this->as('hod')->postJson("/api/swap-requests/$sid/cancel")
            ->assertOk()
            ->assertJsonPath('status', 'cancelled');
    }

    // ------------------------------------------------------------ list

    public function test_list_is_scoped_by_role(): void
    {
        $mine = $this->create()->json('id');

        $theirs = $this->create(who: 'teacher2', entry: 'e4', target: 'e6')
            ->json('id');

        $hodMine = $this->create(who: 'hod', entry: 'e7', target: 'e2')
            ->assertCreated()
            ->json('id');

        $ids = fn (string $who) => array_column(
            $this->as($who)->getJson('/api/swap-requests')->assertOk()->json(),
            'id'
        );

        $this->assertSame([$mine], $ids('teacher'));
        $this->assertSame([$theirs], $ids('teacher2'));
        $this->assertSame([$hodMine], $ids('hod'));
        $this->assertSame([], $ids('hod_cs'));

        $this->assertEqualsCanonicalizing(
            [$mine, $theirs, $hodMine],
            $ids('coordinator')
        );

        $this->assertSame([], $ids('coordinator_cs'));

        $this->assertEqualsCanonicalizing(
            [$mine, $theirs, $hodMine],
            $ids('admin')
        );

        $this->as('student')->getJson('/api/swap-requests')
            ->assertForbidden();
    }

    // ------------------------------------------------------------ unlinked entries and teachers

    public function test_swap_for_an_entry_with_no_teacher_is_refused_not_a_crash(): void
    {
        $orphan = $this->entry(
            $this->secB,
            $this->c2,
            $this->t2,
            $this->r2,
            'Thursday',
            14,
            15
        );

        $orphan->update(['teacher_id' => null]);

        $this->as('teacher')->postJson('/api/swap-requests', [
            'entry_id' => $orphan->id,
            'target_entry_id' => $this->e['e3']->id,
        ])->assertForbidden();
    }

    public function test_swap_with_a_teacher_who_has_no_login_still_works(): void
    {
        $this->t2->update(['user_id' => null]);

        $this->create()->assertCreated();

        $this->assertEqualsCanonicalizing(
            [$this->users['teacher']->id, $this->users['student']->id],
            Notification::pluck('user_id')->all()
        );
    }

    // ------------------------------------------------------------ helpers

    private function entry(
        Section $section,
        Course $course,
        Teacher $teacher,
        Room $room,
        string $day,
        int $start,
        int $end
    ): TimetableEntry {
        return TimetableEntry::factory()->create([
            'section_id' => $section->id,
            'course_id' => $course->id,
            'teacher_id' => $teacher->id,
            'room_id' => $room->id,
            'day_of_week' => $day,
            'start_time' => sprintf('%02d:00:00', $start),
            'end_time' => sprintf('%02d:00:00', $end),
        ]);
    }

    private function as(string $who): static
    {
        return $this->asUser($this->users[$who]);
    }

    private function create(
        string $who = 'teacher',
        string $entry = 'e1',
        string $target = 'e3',
        ?string $reason = null
    ): TestResponse {
        return $this->as($who)->postJson('/api/swap-requests', array_filter([
            'entry_id' => $this->e[$entry]->id,
            'target_entry_id' => $this->e[$target]->id,
            'reason' => $reason,
        ], fn ($v) => $v !== null));
    }
}
