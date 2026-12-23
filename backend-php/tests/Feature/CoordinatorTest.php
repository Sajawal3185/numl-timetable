<?php

namespace Tests\Feature;

use App\Models\Department;
use App\Models\Event;
use App\Models\Room;
use App\Models\Teacher;
use App\Models\User;
use App\Rules\PersonName;
use App\Support\Roles;
use Illuminate\Database\UniqueConstraintViolationException;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;
use Tests\TestCase;

/**
 * The coordinator role (decided 3 Dec): one per department, runs that
 * department's Timetable; one HOD per department; handing over; nothing in the
 * Archive. Swaps, makeups and timetable import have their coordinator cases next
 * to the HOD ones (SwapsApiTest, MakeupApiTest, TimetableImportTest).
 */
class CoordinatorTest extends TestCase
{
    private Department $se;

    private Department $cs;

    private User $coordinator;

    private User $admin;

    protected function setUp(): void
    {
        parent::setUp();

        $this->se = Department::factory()->create(['name' => 'Software Engineering', 'code' => 'SE']);
        $this->cs = Department::factory()->create(['name' => 'Computer Science', 'code' => 'CS']);
        $this->coordinator = User::factory()->coordinator()->create(['name' => 'Mr. Kamran', 'department_id' => $this->se->id]);
        $this->admin = User::factory()->admin()->create(['name' => 'Admin']);
    }

    private function teacher(string $name, ?Department $dept = null): User
    {
        return User::factory()->teacher()->create(['name' => $name, 'department_id' => ($dept ?? $this->se)->id]);
    }

    // ------------------------------------------------------------ names

    public function test_coordinator_corrects_a_name_in_their_department_only(): void
    {
        $odd = $this->teacher('-1');   // signed up before names were checked
        $cs = $this->teacher('Dr. Usman', $this->cs);
        $this->asUser($this->coordinator);

        $this->putJson("/api/admin/users/{$odd->id}", ['name' => '  Dr. Nargis Fatima '])->assertOk()
            ->assertJsonPath('name', 'Dr. Nargis Fatima');
        $this->assertSame('Dr. Nargis Fatima', $odd->fresh()->name);

        $this->putJson("/api/admin/users/{$odd->id}", ['name' => '-1'])->assertStatus(422)
            ->assertJsonPath('detail.0.msg', PersonName::MESSAGE);
        $this->putJson("/api/admin/users/{$cs->id}", ['name' => 'Someone Else'])->assertNotFound();
        $this->assertSame(['Dr. Nargis Fatima', 'Dr. Usman'], [$odd->fresh()->name, $cs->fresh()->name]);
    }

    // ------------------------------------------------------------ appointing

    public function test_admin_appoints_one_coordinator_per_department(): void
    {
        $other = $this->teacher('Dr. Ali');
        $cs = $this->teacher('Dr. Usman', $this->cs);
        $this->asUser($this->admin);

        $this->putJson("/api/admin/users/{$other->id}", ['role' => 'coordinator'])->assertStatus(409)
            ->assertExactJson(['detail' => 'SE already has a coordinator (Mr. Kamran). Change them back to teacher first.']);
        $this->putJson("/api/admin/users/{$cs->id}", ['role' => 'coordinator'])->assertOk()->assertJsonPath('role', 'coordinator');

        // two steps for an admin: the old one back to teacher, then the new one
        $this->putJson("/api/admin/users/{$this->coordinator->id}", ['role' => 'teacher'])->assertOk();
        $this->putJson("/api/admin/users/{$other->id}", ['role' => 'coordinator'])->assertOk();
        // and a coordinator moved into a department that has one is refused too
        $this->putJson("/api/admin/users/{$cs->id}", ['department_id' => $this->se->id])->assertStatus(409);
    }

    public function test_the_database_allows_one_hod_and_one_coordinator_per_department(): void
    {
        User::factory()->hod()->create(['department_id' => $this->se->id]);
        User::factory()->hod()->create(['department_id' => $this->cs->id]);   // another department: fine
        User::factory()->teacher()->count(2)->create(['department_id' => $this->se->id]);   // teachers: any number

        $this->expectException(UniqueConstraintViolationException::class);
        User::factory()->coordinator()->create(['department_id' => $this->se->id]);
    }

    public function test_the_migration_rolls_back_and_forward_without_coordinators(): void
    {
        if (DB::getDriverName() !== 'sqlite') {
            // MySQL commits on ALTER TABLE, which would leave this test's rows behind
            $this->markTestSkipped('needs SQLite, whose schema changes roll back with the test');
        }
        $migration = require database_path('migrations/2026_12_03_000001_add_coordinator_role.php');
        $this->coordinator->forceFill(['role' => 'teacher'])->save();   // down() needs no coordinators

        $migration->down();
        $this->assertFalse(Schema::hasColumn('users', 'lead_department_id'));
        $migration->up();

        User::factory()->hod()->create(['department_id' => $this->se->id]);
        $this->expectException(UniqueConstraintViolationException::class);   // the index is back
        User::factory()->hod()->create(['department_id' => $this->se->id]);
    }

    public function test_hod_and_coordinator_are_two_people(): void
    {
        $this->asUser($this->admin);

        // one account has one role: making the coordinator HOD stops them being coordinator
        $this->putJson("/api/admin/users/{$this->coordinator->id}", ['role' => 'hod'])->assertOk()->assertJsonPath('role', 'hod');
        $this->assertSame(0, User::where('role', 'coordinator')->count());
    }

    // ------------------------------------------------------------ what a coordinator may do

    public function test_coordinator_sees_only_their_departments_staff(): void
    {
        $this->teacher('Dr. Ali');
        $this->teacher('Dr. Usman', $this->cs);
        User::factory()->student()->create(['name' => 'Ali Hassan', 'department_id' => $this->se->id]);
        $this->asUser($this->coordinator);

        $names = fn (string $q = '') => array_column($this->getJson("/api/admin/users$q")->assertOk()->json(), 'name');
        $this->assertSame(['Dr. Ali', 'Mr. Kamran'], $names());
        $this->assertSame([], $names("?department_id={$this->cs->id}"));   // filters only narrow it
        $this->assertSame([], $names('?role=student'));
    }

    public function test_an_admin_sets_the_hod_and_a_coordinator_no_longer_does(): void
    {
        $ali = $this->teacher('Dr. Ali');
        $sara = $this->teacher('Ms. Sara');
        // Q8 (web_hod.docx, 18 Dec): a coordinator sets no role, the HOD's included
        $this->asUser($this->coordinator);
        $this->putJson("/api/admin/users/{$ali->id}", ['role' => 'hod'])->assertForbidden()
            ->assertExactJson(['detail' => 'A coordinator can change only name and teacher_id']);
        $this->assertSame('teacher', $ali->fresh()->role);

        // the one-HOD rule, now from an admin
        $this->asUser($this->admin);
        $this->putJson("/api/admin/users/{$ali->id}", ['role' => 'hod'])->assertOk()->assertJsonPath('role', 'hod');
        $this->putJson("/api/admin/users/{$sara->id}", ['role' => 'hod'])->assertStatus(409)
            ->assertExactJson(['detail' => 'SE already has a HOD (Dr. Ali). Change them back to teacher first.']);
        $this->putJson("/api/admin/users/{$ali->id}", ['role' => 'teacher'])->assertOk();
        $this->putJson("/api/admin/users/{$sara->id}", ['role' => 'hod'])->assertOk();
    }

    public function test_coordinator_stays_inside_their_department(): void
    {
        $cs = $this->teacher('Dr. Usman', $this->cs);
        $student = User::factory()->student()->create(['department_id' => $this->se->id]);
        $ali = $this->teacher('Dr. Ali');
        $this->asUser($this->coordinator);

        // other departments' accounts and students: as if they weren't there
        $this->putJson("/api/admin/users/{$cs->id}", ['name' => 'Dr. Usman Ali'])->assertNotFound();
        $this->putJson("/api/admin/users/{$student->id}", ['name' => 'Some Student'])->assertNotFound();
        $this->putJson("/api/admin/users/{$this->admin->id}", ['name' => 'Some Admin'])->assertNotFound();
        // only name and teacher record (Q8, 18 Dec: no role any more): department, password,
        // roll number and role are not a coordinator's
        foreach ([['department_id' => $this->cs->id], ['password' => 'new-password-1'], ['role' => 'hod', 'department_id' => $this->se->id],
            ['role' => 'admin'], ['role' => 'teacher']] as $body) {
            $this->putJson("/api/admin/users/{$ali->id}", $body)->assertForbidden()
                ->assertExactJson(['detail' => 'A coordinator can change only name and teacher_id']);
        }
        $this->putJson("/api/admin/users/{$this->coordinator->id}", ['role' => 'teacher'])->assertForbidden();   // not their own either
        $this->assertSame(['teacher', 'teacher'], [$ali->fresh()->role, $cs->fresh()->role]);
    }

    public function test_coordinator_links_teacher_records_of_their_department(): void
    {
        $ali = $this->teacher('Dr. Ali');
        $own = Teacher::factory()->create(['name' => 'Dr. Ali', 'department_id' => $this->se->id]);
        $theirs = Teacher::factory()->create(['name' => 'Dr. Usman', 'department_id' => $this->cs->id]);
        $this->asUser($this->coordinator);

        $this->putJson("/api/admin/users/{$ali->id}", ['teacher_id' => $theirs->id])->assertForbidden()
            ->assertExactJson(['detail' => 'That teacher record belongs to another department']);
        $this->putJson("/api/admin/users/{$ali->id}", ['teacher_id' => $own->id])->assertOk()->assertJsonPath('teacher_id', $own->id);
        // and sees who is linked, for the picker
        $this->assertSame($ali->id, collect($this->getJson('/api/teachers')->json())->firstWhere('id', $own->id)['user_id']);
    }

    // ------------------------------------------------------------ handing over

    public function test_coordinator_can_no_longer_hand_over(): void
    {
        // Q8 (web_hod.docx, 18 Dec): the HOD appoints the next coordinator
        // (CoordinatorManagementTest); the coordinator can't hand the role on.
        $ali = $this->teacher('Dr. Ali');
        Log::spy();
        $this->asUser($this->coordinator);

        $this->putJson("/api/admin/users/{$ali->id}", ['role' => 'coordinator'])->assertForbidden()
            ->assertExactJson(['detail' => 'A coordinator can change only name and teacher_id']);

        $this->assertSame(['coordinator', 'teacher'], [$this->coordinator->fresh()->role, $ali->fresh()->role]);
        Log::shouldNotHaveReceived('info', ['Role changed', \Mockery::any()]);
    }

    public function test_a_refused_role_change_changes_nobody(): void
    {
        // A role change refused half-way (the teacher record is someone else's) is
        // rolled back whole: before 18 Dec this was a coordinator's hand-over, now an admin's.
        $ali = $this->teacher('Dr. Ali');
        $linked = Teacher::factory()->create(['user_id' => $this->teacher('Dr. Owner')->id, 'department_id' => $this->se->id]);
        $this->asUser($this->admin);
        $this->putJson("/api/admin/users/{$this->coordinator->id}", ['role' => 'teacher'])->assertOk();

        $this->putJson("/api/admin/users/{$ali->id}", ['role' => 'coordinator', 'teacher_id' => $linked->id])->assertStatus(409);
        $this->assertSame(['teacher', 'teacher'], [$this->coordinator->fresh()->role, $ali->fresh()->role]);
        $this->assertSame(0, User::where('role', 'coordinator')->count());
    }

    public function test_a_lead_without_a_department_is_refused_and_nothing_changes(): void
    {
        $loose = User::factory()->teacher()->create(['name' => 'No Dept', 'department_id' => null]);

        // a HOD can't even see them (canManage needs the same department), so an
        // appointment of someone without a department never reaches checkLead
        // (before 18 Dec this was the coordinator's hand-over; Q8)
        $this->asUser(User::factory()->hod()->create(['department_id' => $this->se->id]));
        $this->putJson("/api/admin/users/{$loose->id}", ['role' => 'coordinator'])->assertNotFound();

        $this->asUser($this->admin);
        foreach (['coordinator', 'hod'] as $role) {
            $this->putJson("/api/admin/users/{$loose->id}", ['role' => $role])->assertStatus(400)
                ->assertExactJson(['detail' => "department_id is required when role is $role"]);
        }
        $this->assertSame(['teacher', 'coordinator'], [$loose->fresh()->role, $this->coordinator->fresh()->role]);
    }

    public function test_an_old_hod_without_a_department_can_still_be_edited(): void
    {
        // saved before the rule (forceFill skips the API's checks)
        $old = User::factory()->teacher()->create(['name' => 'Old HOD', 'department_id' => null]);
        $old->forceFill(['role' => 'hod'])->save();
        $record = Teacher::factory()->create(['department_id' => $this->se->id]);
        $this->asUser($this->admin);

        $this->putJson("/api/admin/users/{$old->id}", ['teacher_id' => $record->id])->assertOk();   // role untouched
        $this->putJson("/api/admin/users/{$old->id}", ['department_id' => $this->cs->id])->assertOk()
            ->assertJsonPath('department_id', $this->cs->id);
        // taking the department away again is a change, so it is checked
        $this->putJson("/api/admin/users/{$old->id}", ['department_id' => null])->assertStatus(400);
        $this->assertSame($this->cs->id, $old->fresh()->department_id);
    }

    // ------------------------------------------------------------ events

    public function test_coordinator_manages_their_departments_events_and_the_hod_does_not(): void
    {
        $theirs = Event::create(['title' => 'CS day', 'event_type' => 'department', 'start_date' => '2026-12-10', 'department_id' => $this->cs->id]);
        $everyone = Event::create(['title' => 'Winter break', 'event_type' => 'holiday', 'start_date' => '2026-12-20']);
        $event = ['title' => 'SE seminar', 'event_type' => 'department', 'start_date' => '2026-12-12'];
        $refused = ['detail' => "You can only manage your own department's events"];

        // Q7 (web_hod.docx, decided 18 Dec): the HOD has no events. Every write is the shared 403.
        $this->asUser(User::factory()->hod()->create(['department_id' => $this->se->id]));
        $this->postJson('/api/events', [...$event, 'department_id' => $this->se->id])->assertForbidden()->assertExactJson(['detail' => Roles::DENIED]);
        $this->putJson("/api/events/{$theirs->id}", ['title' => 'x'])->assertForbidden()->assertExactJson(['detail' => Roles::DENIED]);
        $this->deleteJson("/api/events/{$everyone->id}")->assertForbidden()->assertExactJson(['detail' => Roles::DENIED]);

        foreach (['coordinator' => $this->coordinator] as $who) {
            $this->asUser($who);
            $id = $this->postJson('/api/events', [...$event, 'department_id' => $this->se->id])->assertCreated()->json('id');
            $this->putJson("/api/events/$id", ['title' => 'SE seminar (moved)'])->assertOk();
            $this->putJson("/api/events/$id", ['department_id' => $this->cs->id])->assertForbidden()->assertExactJson($refused);
            $this->putJson("/api/events/$id", ['department_id' => null])->assertForbidden();
            $this->deleteJson("/api/events/$id")->assertNoContent();

            $this->postJson('/api/events', $event)->assertForbidden()->assertExactJson($refused);   // university-wide
            $this->postJson('/api/events', [...$event, 'department_id' => $this->cs->id])->assertForbidden();
            $this->putJson("/api/events/{$theirs->id}", ['title' => 'x'])->assertForbidden();
            $this->deleteJson("/api/events/{$everyone->id}")->assertForbidden();
        }
        $this->assertSame(2, Event::count());
    }

    // ------------------------------------------------------------ rooms (review of #141: the API, not only the page)

    public function test_coordinator_cannot_make_a_room_shared_or_another_departments(): void
    {
        $this->asUser($this->coordinator);
        $refused = ['detail' => "You can only manage your own department's rooms. Shared rooms and other departments' rooms are changed by an admin: ask one."];
        $body = ['name' => 'SE-Lab', 'capacity' => 40];

        // A new room is an admin's (Wajiha's coordinator changes, point 5): a coordinator's
        // rooms come from a rooms or timetable upload, whatever the department.
        $this->postJson('/api/rooms', [...$body, 'department_id' => null])->assertForbidden();   // shared
        $this->postJson('/api/rooms', [...$body, 'department_id' => $this->cs->id])->assertForbidden();
        $this->postJson('/api/rooms', $body)->assertForbidden();   // even their own department's
        $this->assertFalse(Room::where('name', 'SE-Lab')->exists());
        $id = Room::factory()->create([...$body, 'department_id' => $this->se->id])->id;   // as an upload makes it

        $this->putJson("/api/rooms/$id", ['department_id' => null])->assertForbidden()->assertExactJson($refused);
        $this->putJson("/api/rooms/$id", ['department_id' => $this->cs->id])->assertForbidden()->assertExactJson($refused);
        $this->assertSame($this->se->id, (int) Room::find($id)->department_id);
    }
}