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

    public function test_same_department_hod_can_approve_request(): void
    {
        $id = $this->create()->json('id');

        $response = $this->as('hod')
            ->postJson("/api/teacher-exemption-requests/$id/approve", [
                'decision_note' => 'Approved',
            ])
            ->assertOk();

        $this->assertSame('approved', $response->json('status'));
        $this->assertSame('Approved', $response->json('decision_note'));
        $this->assertSame(
            $this->users['hod']->id,
            $response->json('decision_by')
        );

        $this->assertNotNull($response->json('decided_at'));

        // Approval must not modify the original timetable.
        $this->assertSame(
            'Monday',
            $this->entries['mine']->fresh()->day_of_week
        );

        // A request cannot be decided twice.
        $this->as('hod')
            ->postJson("/api/teacher-exemption-requests/$id/approve")
            ->assertStatus(409);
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

    public function test_hod_only_sees_requests_from_own_department(): void
    {
        $mine = $this->create()->json('id');

        $this->create(
            who: 'teacher2',
            entry: 'theirs'
        );

        $hodRequests = $this->as('hod')
            ->getJson('/api/teacher-exemption-requests')
            ->assertOk()
            ->json();

        $otherHodRequests = $this->as('hod_cs')
            ->getJson('/api/teacher-exemption-requests')
            ->assertOk()
            ->json();

        $this->assertSame([$mine], array_column($hodRequests, 'id'));
        $this->assertCount(1, $otherHodRequests);
        $this->assertNotSame($mine, $otherHodRequests[0]['id']);
    }

    // ------------------------------------------------------------
    // Helpers
    // ------------------------------------------------------------

    private function as(string $who): static
    {
        return $this->asUser($this->users[$who]);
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
