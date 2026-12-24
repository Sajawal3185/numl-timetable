<?php
namespace Tests\Feature;

use App\Models\Department;
use App\Models\Room;
use App\Models\Section;
use App\Models\Teacher;
use App\Models\TeacherExemptionRequest;
use App\Models\TimetableEntry;
use App\Models\User;
use Carbon\Carbon;
use Illuminate\Testing\TestResponse;
use Tests\TestCase;

class TeacherExemptionApiTest extends TestCase
{
    /** @var array<string, User> */
    private array $users;

    /** @var array<string, TimetableEntry> */
    private array $entries;

    private function classDate(): string
    {
        return Carbon::today()->next(Carbon::MONDAY)->toDateString();
    }

    protected function setUp(): void
    {
        parent::setUp();

        $se = Department::factory()->create([
            'name' => 'Software Engineering',
            'code' => 'SE',
        ]);

        $cs = Department::factory()->create([
            'name' => 'Computer Science',
            'code' => 'CS',
        ]);

        $this->users = [
            'teacher' => User::factory()->role('teacher')->create([
                'department_id' => $se->id,
            ]),
            'teacher2' => User::factory()->role('teacher')->create([
                'department_id' => $cs->id,
            ]),
            'hod' => User::factory()->role('hod')->create([
                'department_id' => $se->id,
            ]),
            'hod_cs' => User::factory()->role('hod')->create([
                'department_id' => $cs->id,
            ]),
            'coordinator' => User::factory()->role('coordinator')->create([
                'department_id' => $se->id,
            ]),
            'admin' => User::factory()->role('admin')->create(),
        ];
        $coordinatorTeacher = Teacher::factory()->create([
            'user_id' => $this->users['coordinator']->id,
            'department_id' => $se->id,
        ]);

        $sectionSE = Section::factory()->create([
            'name' => 'BSSE-5A',
            'department_id' => $se->id,
        ]);

        $sectionCS = Section::factory()->create([
            'name' => 'BSCS-5A',
            'department_id' => $cs->id,
        ]);

        $teacher1 = Teacher::factory()->create([
            'user_id' => $this->users['teacher']->id,
            'department_id' => $se->id,
        ]);

        $teacher2 = Teacher::factory()->create([
            'user_id' => $this->users['teacher2']->id,
            'department_id' => $cs->id,
        ]);

        $room = Room::factory()->create();

        $this->entries = [
            'mine' => TimetableEntry::factory()->create([
                'section_id' => $sectionSE->id,
                'teacher_id' => $teacher1->id,
                'room_id' => $room->id,
                'day_of_week' => 'Monday',
                'start_time' => '09:00:00',
                'end_time' => '10:00:00',
            ]),

            'coordinators' => TimetableEntry::factory()->create([
                'section_id' => $sectionSE->id,
                'teacher_id' => $coordinatorTeacher->id,
                'room_id' => $room->id,
                'day_of_week' => 'Monday',
                'start_time' => '13:00:00',
                'end_time' => '14:00:00',
            ]),

            'theirs' => TimetableEntry::factory()->create([
                'section_id' => $sectionCS->id,
                'teacher_id' => $teacher2->id,
                'room_id' => $room->id,
                'day_of_week' => 'Monday',
                'start_time' => '11:00:00',
                'end_time' => '12:00:00',
            ]),
        ];
    }

    // ------------------------------------------------------------
    // Create requests
    // ------------------------------------------------------------

    public function test_teacher_can_request_exemption_for_own_class(): void
    {
        $response = $this->create()->assertCreated();

        $this->assertSame('pending', $response->json('status'));
        $this->assertSame(
            $this->entries['mine']->id,
            $response->json('timetable_entry_id')
        );
        $this->assertSame($this->classDate(), $response->json('class_date'));
        $this->assertSame('Personal reason', $response->json('reason'));

        $this->assertDatabaseHas('teacher_exemption_requests', [
            'teacher_id' => $this->entries['mine']->teacher_id,
            'timetable_entry_id' => $this->entries['mine']->id,
            'status' => 'pending',
        ]);
    }

    public function test_teacher_cannot_request_exemption_for_another_teachers_class(): void
    {
        $this->create(entry: 'theirs')->assertForbidden();

        $this->assertSame(0, TeacherExemptionRequest::count());
    }

    public function test_wrong_weekday_is_rejected(): void
    {
        $wrongDate = Carbon::today()
            ->next(Carbon::TUESDAY)
            ->toDateString();

        $this->create(date: $wrongDate)->assertStatus(422);

        $this->assertSame(0, TeacherExemptionRequest::count());
    }

    public function test_duplicate_pending_request_is_rejected(): void
    {
        $this->create()->assertCreated();

        $this->create()->assertStatus(409);

        $this->assertSame(1, TeacherExemptionRequest::count());
    }

    public function test_invalid_roles_cannot_submit_requests(): void
    {
        $this->create(who: 'hod')->assertForbidden();
        $this->create(who: 'hod_cs')->assertForbidden();
        $this->create(who: 'admin')->assertForbidden();
    }

    // ------------------------------------------------------------
    // Approve and reject
    // ------------------------------------------------------------

    public function test_coordinator_not_hod_approves_a_teachers_request(): void
    {
        // Amna's HOD doc: the HOD is not involved in teachers' requests (and writes
        // nothing, #31); the department's coordinator decides them.
        $id = $this->create()->json('id');
        $this->as('hod')->postJson("/api/teacher-exemption-requests/$id/approve", ['decision_note' => 'Approved'])->assertForbidden();

        $response = $this->as('coordinator')
            ->postJson("/api/teacher-exemption-requests/$id/approve", [
                'decision_note' => 'Approved',
            ])
            ->assertOk();

        $this->assertSame('approved', $response->json('status'));
        $this->assertSame('Approved', $response->json('decision_note'));
        $this->assertSame($this->users['coordinator']->id, $response->json('decision_by'));
    }

    public function test_same_department_coordinator_can_reject_request(): void
    {
        $id = $this->create()->json('id');

        $response = $this->as('coordinator')
            ->postJson("/api/teacher-exemption-requests/$id/reject", [
                'decision_note' => 'Request rejected',
            ])
            ->assertOk();

        $this->assertSame('rejected', $response->json('status'));
        $this->assertSame(
            'Request rejected',
            $response->json('decision_note')
        );

        // Rejection must also leave the timetable unchanged.
        $this->assertSame(
            'Monday',
            $this->entries['mine']->fresh()->day_of_week
        );
    }

    public function test_other_department_hod_cannot_decide_request(): void
    {
        $id = $this->create()->json('id');

        $this->as('hod_cs')
            ->postJson("/api/teacher-exemption-requests/$id/approve")
            ->assertForbidden();

        $this->assertDatabaseHas('teacher_exemption_requests', [
            'id' => $id,
            'status' => 'pending',
        ]);
    }

    public function test_admin_can_approve_request(): void
    {
        $id = $this->create()->json('id');

        $this->as('admin')
            ->postJson("/api/teacher-exemption-requests/$id/approve")
            ->assertOk()
            ->assertJsonPath('status', 'approved');
    }

    public function test_hod_decides_only_the_coordinators_own_request(): void
    {
        foreach (['approve' => 'approved', 'reject' => 'rejected'] as $action => $status) {
            $id = $this->create(who: 'coordinator', entry: 'coordinators')->assertCreated()->json('id');
            $url = "/api/teacher-exemption-requests/$id/$action";

            $this->as('coordinator')->postJson($url)->assertForbidden();   // nobody decides their own
            $this->as('hod_cs')->postJson($url)->assertForbidden();

            $this->as('hod')->postJson($url)->assertOk()
                ->assertJsonPath('status', $status)
                ->assertJsonPath('decision_by', $this->users['hod']->id);
        }
    }

    // ------------------------------------------------------------
    // List requests
    // ------------------------------------------------------------

    public function test_teacher_only_sees_own_requests(): void
    {
        $mine = $this->create()->json('id');

        $theirs = $this->create(
            who: 'teacher2',
            entry: 'theirs'
        )->json('id');

        $myRequests = $this->as('teacher')
            ->getJson('/api/teacher-exemption-requests')
            ->assertOk()
            ->json();

        $otherRequests = $this->as('teacher2')
            ->getJson('/api/teacher-exemption-requests')
            ->assertOk()
            ->json();

        $this->assertSame([$mine], array_column($myRequests, 'id'));
        $this->assertSame([$theirs], array_column($otherRequests, 'id'));
    }

    public function test_each_lead_lists_only_what_they_decide(): void
    {
        $teachers = $this->create()->json('id');
        $coordinators = $this->create(who: 'coordinator', entry: 'coordinators')->json('id');
        $other = $this->create(who: 'teacher2', entry: 'theirs')->json('id');

        $this->assertSame([$teachers], $this->listed('coordinator', 'to_decide'));
        $this->assertSame([$coordinators], $this->listed('coordinator', 'mine'));
        $this->assertSame([$coordinators], $this->listed('hod', 'to_decide'));
        $this->assertSame([$coordinators], $this->listed('hod'));
        $this->assertSame([], $this->listed('hod_cs', 'to_decide'));
        $this->assertSame([], $this->listed('teacher', 'to_decide'));
        $this->assertSame([$other, $coordinators, $teachers], $this->listed('admin', 'to_decide'));
        $this->as('hod')->getJson('/api/teacher-exemption-requests?scope=all')->assertStatus(422);
    }

    // ------------------------------------------------------------
    // Helpers
    // ------------------------------------------------------------

    private function as(string $who): static
    {
        return $this->asUser($this->users[$who]);
    }

    /** @return list<int> */
    private function listed(string $who, ?string $scope = null): array
    {
        return array_column($this->as($who)
            ->getJson('/api/teacher-exemption-requests'.($scope ? "?scope=$scope" : ''))
            ->assertOk()->json(), 'id');
    }

    private function create(
        string $who = 'teacher',
        string $entry = 'mine',
        ?string $date = null
    ): TestResponse {
        return $this->as($who)->postJson(
            '/api/teacher-exemption-requests',
            [
                'timetable_entry_id' => $this->entries[$entry]->id,
                'class_date' => $date ?? $this->classDate(),
                'reason' => 'Personal reason',
            ]
        );
    }
}
