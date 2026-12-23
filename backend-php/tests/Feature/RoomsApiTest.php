<?php

namespace Tests\Feature;

use App\Models\Course;
use App\Models\Department;
use App\Models\MakeupClass;
use App\Models\Room;
use App\Models\Section;
use App\Models\Teacher;
use App\Models\TimetableEntry;
use App\Support\Roles;
use Carbon\CarbonImmutable;
use Tests\TestCase;

/** Port of backend/tests/test_rooms_api.py: rooms, empty-room search, departments, courses. */
class RoomsApiTest extends TestCase
{
    private Department $dept;

    private Course $c1;

    private Room $small;

    /** conftest.py's seed: one department, two courses, three rooms. */
    protected function setUp(): void
    {
        parent::setUp();

        $this->dept = Department::factory()->create(['name' => 'Software Engineering', 'code' => 'SE']);
        $this->c1 = Course::factory()->create(['code' => 'CS101', 'title' => 'Programming Fundamentals', 'department_id' => $this->dept->id]);
        Course::factory()->create(['code' => 'SE201', 'title' => 'Software Design', 'department_id' => $this->dept->id]);
        $this->small = Room::factory()->create(['name' => 'R-1', 'capacity' => 30]);
        Room::factory()->create(['name' => 'R-2', 'capacity' => 60]);
        Room::factory()->create(['name' => 'LT-1', 'capacity' => 150]);
    }

    public function test_list_and_filter_rooms(): void
    {
        $this->asRole('student');

        $this->assertSame(['LT-1', 'R-1', 'R-2'], $this->getJson('/api/rooms')->assertOk()->json('*.name'));
        $big = $this->getJson('/api/rooms?min_capacity=50')->json('*.name');
        $this->assertEqualsCanonicalizing(['R-2', 'LT-1'], $big);
        $this->assertSame('LT-1', $this->getJson('/api/rooms?search=lt')->json('0.name'));
        $this->getJson('/api/rooms?min_capacity=0')->assertStatus(422);
    }

    public function test_room_fields_match_room_out(): void
    {
        $this->asRole('student');

        $this->getJson("/api/rooms/{$this->small->id}")->assertOk()
            ->assertExactJson(['id' => $this->small->id, 'name' => 'R-1', 'capacity' => 30, 'building' => null,
                'room_type' => 'lecture', 'department_id' => null]);
    }

    public function test_get_room_404(): void
    {
        $this->asRole('student');

        $this->getJson('/api/rooms/999')->assertNotFound()->assertExactJson(['detail' => 'Room not found']);
    }

    public function test_rooms_need_a_login(): void
    {
        $this->getJson('/api/rooms')->assertUnauthorized();
        $this->getJson('/api/departments')->assertUnauthorized();
    }

    public function test_create_and_update_room_permissions(): void
    {
        $body = ['name' => 'R-9', 'capacity' => 45, 'building' => 'Block A'];

        $this->asRole('student');
        $this->postJson('/api/rooms', $body)->assertForbidden();
        $this->asRole('teacher');
        $this->postJson('/api/rooms', $body)->assertForbidden();
        $this->asRole('admin');
        $created = $this->postJson('/api/rooms', $body)->assertCreated();   // an admin's room is shared unless said
        $this->assertSame(['id' => $created->json('id'), ...$body, 'room_type' => 'lecture', 'department_id' => null], $created->json());
        $shared = $created->json('id');

        $this->postJson('/api/rooms', $body)->assertStatus(409)
            ->assertExactJson(['detail' => 'A room with this name already exists']);
        $this->postJson('/api/rooms', ['name' => 'X', 'capacity' => 0])->assertStatus(422);
        $rid = $this->postJson('/api/rooms', ['name' => 'R-10', 'capacity' => 45, 'department_id' => ($dept = Department::factory()->create())->id])
            ->assertCreated()->assertJsonPath('department_id', $dept->id)->json('id');

        // A new room is an admin's only: a HOD or coordinator uploads a rooms list instead.
        $this->asRole('hod', ['department_id' => $dept->id]);   // Q7 (web_hod.docx): no rooms for the HOD
        $this->postJson('/api/rooms', ['name' => 'R-11', 'capacity' => 45])->assertForbidden();
        $this->putJson("/api/rooms/$shared", ['capacity' => 55])->assertForbidden()->assertExactJson(['detail' => Roles::DENIED]);
        $this->putJson("/api/rooms/$rid", ['capacity' => 55])->assertForbidden()->assertExactJson(['detail' => Roles::DENIED]);   // not even their own
        $this->asRole('coordinator', ['department_id' => $dept->id]);
        $this->postJson('/api/rooms', ['name' => 'R-11', 'capacity' => 45])->assertForbidden();
        // a coordinator changes a shared room's details (Wajiha's point 7), but not who it belongs to
        $this->putJson("/api/rooms/$shared", ['capacity' => 55])->assertOk()
            ->assertJsonPath('capacity', 55)->assertJsonPath('department_id', null);
        $this->putJson("/api/rooms/$shared", ['department_id' => $dept->id])->assertForbidden();
        $this->assertNull(Room::find($shared)->department_id);
        $this->putJson("/api/rooms/$rid", ['capacity' => 55])->assertOk()->assertJsonPath('capacity', 55);   // a coordinator's own: still changed
        $this->putJson("/api/rooms/$rid", ['name' => 'R-1'])->assertStatus(409);
        $this->putJson("/api/rooms/$rid", ['name' => 'R-10'])->assertOk();   // its own name is fine
        $this->putJson('/api/rooms/999', ['capacity' => 10])->assertNotFound();
        $this->putJson("/api/rooms/$rid", ['capacity' => 61])->assertStatus(422);   // 60 seats at most
        $this->putJson("/api/rooms/$rid", ['capacity' => 60])->assertOk();
    }

    public function test_update_changes_only_the_fields_sent(): void
    {
        $room = Room::factory()->create(['name' => 'B-1', 'capacity' => 40, 'building' => 'Block B']);
        $this->asRole('admin');

        $this->putJson("/api/rooms/{$room->id}", ['building' => null])->assertOk()
            ->assertJson(['name' => 'B-1', 'capacity' => 40, 'building' => null]);
        $this->putJson("/api/rooms/{$room->id}", ['capacity' => null])->assertOk()->assertJsonPath('capacity', null);
        $this->putJson("/api/rooms/{$room->id}", ['name' => null])->assertStatus(422);
    }

    public function test_empty_rooms_respects_overlap_boundaries(): void
    {
        // R-1 is busy Monday 10:00-11:00
        TimetableEntry::factory()->create([
            'section_id' => Section::factory()->create(['department_id' => $this->dept->id])->id,
            'course_id' => $this->c1->id, 'room_id' => $this->small->id, 'teacher_id' => null,
            'day_of_week' => 'Monday', 'start_time' => '10:00:00', 'end_time' => '11:00:00',
        ]);
        $this->asRole('student');

        $free = function (string $day, string $start, string $end, array $extra = []): array {
            $query = http_build_query(['day' => $day, 'start' => $start, 'end' => $end, ...$extra]);
            $names = $this->getJson("/api/rooms/empty?$query")->assertOk()->json('*.name');
            sort($names);

            return $names;
        };

        $this->assertSame(['LT-1', 'R-2'], $free('Monday', '10:30', '11:30'));          // overlaps R-1
        $this->assertSame(['LT-1', 'R-2'], $free('Monday', '09:00', '10:30'));          // overlaps at the start
        $this->assertSame(['LT-1', 'R-1', 'R-2'], $free('Monday', '11:00', '12:00'));   // starts exactly when it ends
        $this->assertSame(['LT-1', 'R-1', 'R-2'], $free('Monday', '09:00', '10:00'));   // ends exactly when it starts
        $this->assertSame(['LT-1', 'R-1', 'R-2'], $free('Tuesday', '10:00', '11:00'));  // other day
        $this->assertSame(['LT-1'], $free('mon', '10:00', '11:00', ['min_capacity' => 100]));
    }

    public function test_a_booked_makeup_class_takes_its_room_too(): void
    {
        $section = Section::factory()->create(['department_id' => $this->dept->id]);
        $teacher = Teacher::factory()->create(['department_id' => $this->dept->id]);
        $makeup = fn (Room $room, string $status) => MakeupClass::create([
            'course_id' => $this->c1->id, 'section_id' => $section->id, 'teacher_id' => $teacher->id, 'room_id' => $room->id,
            'day_of_week' => 'Wednesday', 'start_time' => '14:00:00', 'end_time' => '15:00:00', 'status' => $status,
        ]);
        $makeup(Room::where('name', 'R-2')->sole(), 'scheduled');   // R-2 booked Wednesday 14:00-15:00
        $makeup(Room::where('name', 'LT-1')->sole(), 'cancelled');   // a cancelled one frees it again
        $this->asRole('student');

        $names = fn (string $q) => collect($this->getJson("/api/rooms/empty?$q")->assertOk()->json('*.name'))->sort()->values()->all();
        $this->assertSame(['LT-1', 'R-1'], $names('day=Wednesday&start=14:30&end=15:30'));
        $this->assertSame(['LT-1', 'R-1', 'R-2'], $names('day=Wednesday&start=15:00&end=16:00'));   // after it ends
        $this->assertSame(['LT-1', 'R-1', 'R-2'], $names('day=Thursday&start=14:00&end=15:00'));    // another day
    }

    public function test_a_dated_makeup_takes_its_room_on_that_date_only(): void   // review of #146
    {
        $this->travelTo(CarbonImmutable::parse('2026-12-09 09:00', 'Asia/Karachi'));   // a Wednesday
        $section = Section::factory()->create(['department_id' => $this->dept->id]);
        $teacher = Teacher::factory()->create(['department_id' => $this->dept->id]);
        $book = fn (string $room, ?string $date, string $start = '14:00:00', string $end = '15:00:00') => MakeupClass::create([
            'course_id' => $this->c1->id, 'section_id' => $section->id, 'teacher_id' => $teacher->id,
            'room_id' => Room::where('name', $room)->sole()->id, 'day_of_week' => 'Wednesday', 'class_date' => $date,
            'start_time' => $start, 'end_time' => $end, 'status' => 'scheduled',
        ]);
        $book('R-2', '2026-12-16');   // next Wednesday
        $book('LT-1', '2026-12-09');  // today
        $this->asRole('student');
        $names = fn (string $q) => collect($this->getJson("/api/rooms/empty?$q")->assertOk()->json('*.name'))->sort()->values()->all();

        $this->assertSame(['R-1', 'R-2'], $names('day=Wednesday&start=14:00&end=15:00'));            // today: R-2's is next week
        $this->assertSame(['LT-1', 'R-1'], $names('date=2026-12-16&start=14:00&end=15:00'));         // next week: R-2 is taken
        $this->assertSame(['LT-1', 'R-1'], $names('day=wed&date=2026-12-16&start=14:00&end=15:00'));
        $this->getJson('/api/rooms/empty?day=Thursday&date=2026-12-16&start=14:00&end=15:00')->assertStatus(422)
            ->assertExactJson(['detail' => '2026-12-16 is a Wednesday, not a Thursday']);
        $this->getJson('/api/rooms/empty?date=16-12-2026&start=14:00&end=15:00')->assertStatus(422);

        // the edges: a makeup starting exactly when the search ends doesn't take the room
        $book('R-1', null, '16:00:00', '17:00:00');
        $this->assertContains('R-1', $names('day=Wednesday&start=15:00&end=16:00'));
        // with the other filters too
        $this->assertSame(['R-2'], $names('day=Wednesday&start=14:00&end=15:00&min_capacity=45'));
    }

    public function test_times_are_24_hour_clock_times(): void
    {
        // R-1 busy Monday 07:30-08:30 in the morning
        TimetableEntry::factory()->create([
            'section_id' => Section::factory()->create(['department_id' => $this->dept->id])->id,
            'course_id' => $this->c1->id, 'room_id' => $this->small->id, 'teacher_id' => null,
            'day_of_week' => 'Monday', 'start_time' => '07:30:00', 'end_time' => '08:30:00',
        ]);
        $this->asRole('student');
        $free = fn (string $start, string $end) => in_array('R-1',
            $this->getJson("/api/rooms/empty?day=Monday&start=$start&end=$end")->assertOk()->json('*.name'), true);

        // "07:00" is 7 in the morning (a timetable sheet's "7:00" means 7 PM, the API's doesn't)
        $this->assertFalse($free('07:00', '08:30'));
        $this->assertFalse($free('7:00', '8:00'));
        $this->assertTrue($free('19:00', '20:30'));
        $this->assertTrue($free('12:00', '13:00'));     // noon
        $this->assertTrue($free('00:30', '07:30'));     // just after midnight, up to the class
        $this->assertFalse($free('08:00', '08:15'));
        $this->getJson('/api/rooms/empty?day=Monday&start=10:00&end=09:00')->assertStatus(422)
            ->assertExactJson(['detail' => 'end must be after start']);
        $this->getJson('/api/rooms/empty?day=Monday&start=25:00&end=26:00')->assertStatus(422)
            ->assertExactJson(['detail' => 'start and end must look like HH:MM']);
    }

    public function test_empty_rooms_validation(): void
    {
        $this->asRole('student');

        $this->getJson('/api/rooms/empty?day=Funday&start=9:00&end=10:00')->assertStatus(422)
            ->assertExactJson(['detail' => "Unrecognised day: 'Funday'"]);
        $this->getJson('/api/rooms/empty?day=Monday&start=xx&end=10:00')->assertStatus(422)
            ->assertExactJson(['detail' => 'start and end must look like HH:MM']);
        $this->getJson('/api/rooms/empty?day=Monday&start=11:00&end=10:00')->assertStatus(422)
            ->assertExactJson(['detail' => 'end must be after start']);
        $this->getJson('/api/rooms/empty?day=Monday&start=09:00')->assertStatus(422)
            ->assertJsonPath('detail.0.loc', ['query', 'end']);
    }

    public function test_empty_rooms_lists_unknown_capacity_last(): void
    {
        Room::factory()->create(['name' => 'A-Unknown', 'capacity' => null]);
        $this->asRole('student');

        $rooms = $this->getJson('/api/rooms/empty?day=Monday&start=09:00&end=10:00')->assertOk()->json();
        $this->assertSame(['R-1', 'R-2', 'LT-1', 'A-Unknown'], array_column($rooms, 'name'));
        $this->assertNull(end($rooms)['capacity']);
    }

    public function test_departments_and_courses(): void
    {
        $this->asRole('student');

        $this->assertSame('SE', $this->getJson('/api/departments')->json('0.code'));
        $this->assertCount(2, $this->getJson('/api/courses')->json());
        $this->assertSame(['SE201'], $this->getJson('/api/courses?search=design')->json('*.code'));
        $this->assertCount(2, $this->getJson("/api/courses?department_id={$this->dept->id}")->json());
        $this->assertSame([], $this->getJson('/api/courses?department_id=999')->json());
        $this->getJson('/api/courses?search=cs1')->assertExactJson([[
            'id' => $this->c1->id, 'code' => 'CS101', 'title' => 'Programming Fundamentals',
            'credit_hours' => 3, 'department_id' => $this->dept->id,
        ]]);
    }
}
