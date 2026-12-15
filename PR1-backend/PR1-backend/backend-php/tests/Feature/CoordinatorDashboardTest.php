<?php

namespace Tests\Feature;

use App\Models\Department;
use App\Models\Event;
use App\Models\Room;
use App\Models\Section;
use App\Models\Teacher;
use App\Models\User;
use Tests\TestCase;

/** GET /api/coordinator/dashboard: the counts behind the coordinator's home page. */
class CoordinatorDashboardTest extends TestCase
{
    private Department $se;

    private Department $cs;

    private User $coordinator;

    protected function setUp(): void
    {
        parent::setUp();
        $this->se = Department::factory()->create(['name' => 'Software Engineering', 'code' => 'SE']);
        $this->cs = Department::factory()->create(['name' => 'Computer Science', 'code' => 'CS']);
        $this->coordinator = User::factory()->coordinator()->create(['department_id' => $this->se->id]);
    }

    public function test_only_a_coordinator_may_open_it(): void
    {
        $this->getJson('/api/coordinator/dashboard')->assertUnauthorized();

        foreach (['teacher', 'hod', 'admin'] as $role) {
            $user = User::factory()->{$role}()->create(['department_id' => $this->se->id]);
            $this->asUser($user)->getJson('/api/coordinator/dashboard')->assertForbidden();
        }
        $this->asUser($this->coordinator)->getJson('/api/coordinator/dashboard')->assertOk();
    }

    public function test_it_counts_only_the_coordinators_own_department(): void
    {
        $linked = User::factory()->teacher()->create(['department_id' => $this->se->id]);
        Teacher::factory()->create(['user_id' => $linked->id, 'department_id' => $this->se->id]);
        User::factory()->teacher()->create(['department_id' => $this->se->id]);   // no teacher record yet
        User::factory()->teacher()->create(['department_id' => $this->cs->id]);   // another department

        Section::factory()->create(['department_id' => $this->se->id, 'student_count' => 40]);
        Section::factory()->create(['department_id' => $this->se->id, 'student_count' => null]);
        Section::factory()->create(['department_id' => $this->cs->id, 'student_count' => null]);

        Room::factory()->create(['department_id' => $this->se->id, 'capacity' => 30]);
        Room::factory()->create(['department_id' => $this->cs->id, 'capacity' => 30]);

        Event::create(['title' => 'Viva', 'event_type' => 'department', 'start_date' => now()->addDays(3)->toDateString(),
            'department_id' => $this->se->id, 'created_by' => $this->coordinator->id]);
        Event::create(['title' => 'Old', 'event_type' => 'department', 'start_date' => '2020-01-01',
            'department_id' => $this->se->id, 'created_by' => $this->coordinator->id]);

        $this->asUser($this->coordinator)->getJson('/api/coordinator/dashboard')->assertOk()
            ->assertJsonPath('department.code', 'SE')
            ->assertJsonPath('staff.total', 3)        // the coordinator + two teachers
            ->assertJsonPath('staff.unlinked', 2)     // the coordinator and one teacher have no record
            ->assertJsonPath('sections.total', 2)
            ->assertJsonPath('sections.without_student_count', 1)
            ->assertJsonPath('rooms.total', 1)
            ->assertJsonPath('events.upcoming', 1)
            ->assertJsonPath('swaps.pending', 0)
            ->assertJsonPath('makeups.scheduled', 0);
    }

    public function test_a_coordinator_without_a_department_gets_a_clear_422(): void
    {
        $lost = User::factory()->coordinator()->create(['department_id' => null]);
        $this->asUser($lost)->getJson('/api/coordinator/dashboard')->assertStatus(422);
    }
}
