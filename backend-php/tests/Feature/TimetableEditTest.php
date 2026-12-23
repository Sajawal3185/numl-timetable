<?php

namespace Tests\Feature;

use App\Models\Course;
use App\Models\Department;
use App\Models\MakeupClass;
use App\Models\Notification;
use App\Models\Room;
use App\Models\Section;
use App\Models\SwapRequest;
use App\Models\Teacher;
use App\Models\TimetableEntry;
use App\Models\User;
use Illuminate\Http\UploadedFile;
use Tests\Support\Workbooks;
use Tests\TestCase;

/**
 * The Department Timetable page's API: one class added, changed or removed by
 * hand (POST/PUT/DELETE /api/timetable), and a new upload that replaces the
 * department's timetable (POST /api/timetable/import with replace=true).
 */
class TimetableEditTest extends TestCase
{
    private Department $se;

    private Department $cs;

    private Section $a;

    private Section $b;

    private Section $csSection;

    private Course $web;

    private Course $dld;

    private Teacher $qazi;

    private Teacher $abbas;

    private Room $r9;

    private Room $lab;

    private User $teacherUser;

    private User $student;

    private TimetableEntry $monday;

    protected function setUp(): void
    {
        parent::setUp();

        $this->se = Department::factory()->create(['code' => 'SE', 'name' => 'Software Engineering']);
        $this->cs = Department::factory()->create(['code' => 'CS', 'name' => 'Computer Science']);
        $this->a = Section::factory()->create(['name' => 'BSSE - B35 V-A-Mor', 'department_id' => $this->se->id]);
        $this->b = Section::factory()->create(['name' => 'BSSE - B35 V-B-Mor', 'department_id' => $this->se->id]);
        $this->csSection = Section::factory()->create(['name' => 'BSCS 45 - V -A', 'department_id' => $this->cs->id]);
        $this->web = Course::factory()->create(['code' => 'WEBENG', 'title' => 'Web Engineering', 'department_id' => $this->se->id]);
        $this->dld = Course::factory()->create(['code' => 'DLD', 'title' => 'Digital Logic & Design', 'department_id' => $this->se->id]);
        $this->teacherUser = User::factory()->teacher()->create(['department_id' => $this->se->id]);
        $this->qazi = Teacher::factory()->create(['name' => 'Mr. Qazi Shuja', 'department_id' => $this->se->id, 'user_id' => $this->teacherUser->id]);
        $this->abbas = Teacher::factory()->create(['name' => 'Mr. Abbas Amir', 'department_id' => $this->se->id]);
        $this->r9 = Room::factory()->create(['name' => 'Room # 9 - Ghazali']);
        $this->lab = Room::factory()->create(['name' => 'SE Lab I - Ghazali Block']);
        $this->student = User::factory()->student()->create(['department_id' => $this->se->id, 'section_id' => $this->a->id]);
        $this->monday = $this->entry(['section_id' => $this->a->id, 'course_id' => $this->web->id, 'teacher_id' => $this->qazi->id,
            'room_id' => $this->r9->id, 'day_of_week' => 'Monday', 'start_time' => '08:00:00', 'end_time' => '08:50:00']);
    }

    // ------------------------------------------------------------ add, change, remove

    public function test_an_admin_adds_a_class_and_the_teacher_and_students_are_told(): void
    {
        $this->asRole('admin');   // R8/Q5: live is an admin's; a coordinator's goes to a draft (TimetableDraftTest)

        $id = $this->postJson('/api/timetable', ['section_id' => $this->a->id, 'course_id' => $this->dld->id, 'teacher_id' => $this->qazi->id,
            'room_id' => $this->r9->id, 'day_of_week' => 'tuesday', 'start_time' => '9:50', 'end_time' => '10:40'])
            ->assertCreated()
            ->assertJson(['section_id' => $this->a->id, 'day_of_week' => 'Tuesday', 'start_time' => '09:50:00', 'end_time' => '10:40:00'])
            ->json('id');

        $this->assertSame(2, TimetableEntry::where('section_id', $this->a->id)->count());
        $told = Notification::where('type', 'schedule_changed')->get();
        $this->assertEqualsCanonicalizing([$this->teacherUser->id, $this->student->id], $told->pluck('user_id')->all());
        $this->assertSame('Class added to the timetable: DLD for BSSE - B35 V-A-Mor on Tuesday 09:50-10:40 in Room # 9 - Ghazali.', $told[0]->message);
        $this->assertSame($id, $told[0]->related_id);
        // the student's own timetable (the Archive's My Timetable) has it at once
        $this->asUser($this->student)->getJson("/api/timetable?section_id={$this->a->id}")->assertOk()->assertJsonCount(2);
    }

    public function test_a_class_is_moved_to_another_day_room_and_teacher(): void
    {
        $this->asRole('admin');   // R8/Q5: live is an admin's; a coordinator's goes to a draft (TimetableDraftTest)

        $this->putJson("/api/timetable/{$this->monday->id}", ['day_of_week' => 'Wednesday', 'room_id' => $this->lab->id, 'teacher_id' => $this->abbas->id])
            ->assertOk()->assertJson(['day_of_week' => 'Wednesday', 'room_id' => $this->lab->id, 'teacher_id' => $this->abbas->id,
                'start_time' => '08:00:00', 'course_id' => $this->web->id]);

        $message = Notification::where('user_id', $this->student->id)->sole()->message;
        $this->assertSame('Timetable changed: WEBENG for BSSE - B35 V-A-Mor on Wednesday 08:00-08:50 in SE Lab I - Ghazali Block'
            .' (was WEBENG for BSSE - B35 V-A-Mor on Monday 08:00-08:50 in Room # 9 - Ghazali).', $message);
        $this->assertTrue(Notification::where('user_id', $this->teacherUser->id)->exists(), 'the teacher who lost the class is told too');

        $this->putJson("/api/timetable/{$this->monday->id}", ['room_id' => null, 'teacher_id' => null])->assertOk()
            ->assertJson(['room_id' => null, 'teacher_id' => null]);
    }

    public function test_a_class_is_removed_with_the_swap_requests_about_it(): void
    {
        $other = $this->entry(['section_id' => $this->b->id, 'course_id' => $this->dld->id, 'teacher_id' => $this->abbas->id,
            'day_of_week' => 'Tuesday', 'start_time' => '08:00:00', 'end_time' => '08:50:00']);
        SwapRequest::create(['requester_teacher_id' => $this->qazi->id, 'entry_id' => $this->monday->id, 'target_entry_id' => $other->id, 'status' => 'pending']);
        $this->asRole('admin');   // R8/Q5: live by hand is an admin's (was the coordinator; before that the HOD)

        $this->deleteJson("/api/timetable/{$this->monday->id}")->assertNoContent();

        $this->assertNull($this->monday->fresh());
        $this->assertSame(0, SwapRequest::count());
        $this->assertSame('Class removed from the timetable: WEBENG for BSSE - B35 V-A-Mor on Monday 08:00-08:50 in Room # 9 - Ghazali.',
            Notification::where('user_id', $this->student->id)->sole()->message);
        $this->deleteJson("/api/timetable/{$this->monday->id}")->assertNotFound()->assertExactJson(['detail' => 'Class not found']);
    }

    // ------------------------------------------------------------ clashes

    public function test_a_teacher_room_or_section_in_two_places_is_refused_by_name(): void
    {
        $this->entry(['section_id' => $this->b->id, 'course_id' => $this->dld->id, 'teacher_id' => $this->abbas->id, 'room_id' => $this->lab->id,
            'day_of_week' => 'Tuesday', 'start_time' => '10:45:00', 'end_time' => '11:35:00']);
        $this->asRole('admin');   // R8/Q5: live is an admin's; a coordinator's goes to a draft (TimetableDraftTest)
        $move = fn (array $body) => $this->putJson("/api/timetable/{$this->monday->id}", ['day_of_week' => 'Tuesday', 'start_time' => '11:00', 'end_time' => '11:50', ...$body]);

        $move(['teacher_id' => $this->abbas->id, 'room_id' => $this->r9->id])->assertStatus(409)
            ->assertExactJson(['detail' => 'Mr. Abbas Amir already teaches DLD for BSSE - B35 V-B-Mor on Tuesday 10:45-11:35.']);
        $move(['room_id' => $this->lab->id])->assertStatus(409)
            ->assertExactJson(['detail' => 'SE Lab I - Ghazali Block is already used by DLD for BSSE - B35 V-B-Mor on Tuesday 10:45-11:35.']);
        $move(['section_id' => $this->b->id, 'room_id' => $this->r9->id])->assertStatus(409)
            ->assertExactJson(['detail' => 'BSSE - B35 V-B-Mor already has DLD for BSSE - B35 V-B-Mor on Tuesday 10:45-11:35.']);
        $this->assertSame('Monday', $this->monday->fresh()->day_of_week, 'a refused change changes nothing');
        $this->assertSame(0, Notification::count(), 'and tells nobody');

        // a makeup class holds its room too
        MakeupClass::create(['course_id' => $this->dld->id, 'section_id' => $this->b->id, 'teacher_id' => $this->abbas->id, 'room_id' => $this->r9->id,
            'day_of_week' => 'Friday', 'start_time' => '12:30:00', 'end_time' => '13:20:00', 'status' => 'scheduled']);
        $this->putJson("/api/timetable/{$this->monday->id}", ['day_of_week' => 'Friday', 'start_time' => '12:30', 'end_time' => '13:20'])
            ->assertStatus(409)->assertJsonPath('detail', 'Room # 9 - Ghazali is already used by DLD for BSSE - B35 V-B-Mor (a makeup class) on Friday 12:30-13:20.');

        // touching times are not a clash, and the class's own slot never clashes with itself
        $this->putJson("/api/timetable/{$this->monday->id}", ['start_time' => '08:00', 'end_time' => '09:00'])->assertOk();
    }

    public function test_two_groups_of_one_section_at_once_are_not_a_clash(): void
    {
        $this->monday->update(['group_label' => 'Group A']);
        $this->asRole('admin');   // R8/Q5: live is an admin's; a coordinator's goes to a draft (TimetableDraftTest)

        $this->postJson('/api/timetable', ['section_id' => $this->a->id, 'course_id' => $this->dld->id, 'teacher_id' => $this->abbas->id,
            'room_id' => $this->lab->id, 'day_of_week' => 'Monday', 'start_time' => '08:00', 'end_time' => '08:50', 'group_label' => 'Group B'])
            ->assertCreated()->assertJsonPath('group_label', 'Group B');
        $groups = collect($this->getJson("/api/timetable?section_id={$this->a->id}")->assertOk()->json())->pluck('group_label')->sort()->values()->all();
        $this->assertSame(['Group A', 'Group B'], $groups);
        $this->postJson('/api/timetable', ['section_id' => $this->a->id, 'course_id' => $this->web->id, 'day_of_week' => 'Monday',
            'start_time' => '08:00', 'end_time' => '08:50', 'group_label' => 'Group A'])
            ->assertStatus(409);   // the same group twice is
    }

    // ------------------------------------------------------------ who, and bad input

    public function test_only_an_admin_changes_the_live_timetable_by_hand(): void
    {
        $body = ['section_id' => $this->a->id, 'course_id' => $this->dld->id, 'day_of_week' => 'Friday', 'start_time' => '08:00', 'end_time' => '08:50'];

        // R8, Q2 (web_hod.docx, 18 Dec): a coordinator's change goes to the department's
        // draft, their own department's too (TimetableDraftTest); only an admin writes live (Q5).
        foreach ([$this->se, $this->cs] as $dept) {
            $this->asRole('coordinator', ['department_id' => $dept->id]);
            $this->postJson('/api/timetable', $body)->assertForbidden()
                ->assertExactJson(['detail' => "A coordinator's changes go to the department's draft, which the HOD approves"]);
            $this->putJson("/api/timetable/{$this->monday->id}", ['day_of_week' => 'Friday'])->assertForbidden();
            $this->deleteJson("/api/timetable/{$this->monday->id}")->assertForbidden();
        }

        foreach (['teacher', 'student'] as $role) {
            $this->asRole($role, ['department_id' => $this->se->id]);
            $this->postJson('/api/timetable', $body)->assertForbidden();
            $this->putJson("/api/timetable/{$this->monday->id}", ['day_of_week' => 'Friday'])->assertForbidden();
        }

        $this->asRole('admin');
        $this->postJson('/api/timetable', [...$body, 'section_id' => $this->csSection->id])->assertCreated();
        $this->assertSame('Monday', $this->monday->fresh()->day_of_week);
        $this->assertSame(2, TimetableEntry::count());
    }

    public function test_only_an_admin_changes_or_removes_a_class(): void
    {
        $this->asRole('coordinator', ['department_id' => $this->se->id]);
        $this->putJson("/api/timetable/{$this->monday->id}", ['room_id' => null])->assertForbidden()
            ->assertExactJson(['detail' => "A coordinator's changes go to the department's draft, which the HOD approves"]);
        $this->deleteJson("/api/timetable/{$this->monday->id}")->assertForbidden();
        $this->assertNotNull($this->monday->fresh());

        $this->asRole('admin');
        $this->putJson("/api/timetable/{$this->monday->id}", ['day_of_week' => 'Tuesday'])->assertOk();
        $this->deleteJson("/api/timetable/{$this->monday->id}")->assertNoContent();
    }

    public function test_bad_input_is_refused(): void
    {
        $this->asRole('admin');   // changing or removing a class is an admin's
        $put = fn (array $body) => $this->putJson("/api/timetable/{$this->monday->id}", $body);

        $put(['start_time' => '10:00', 'end_time' => '09:00'])->assertStatus(422)
            ->assertExactJson(['detail' => 'The end time must be after the start time, both within the day.']);
        $put(['start_time' => '22:00', 'end_time' => '23:00'])->assertStatus(422)
            ->assertExactJson(['detail' => 'Classes are between 08:00 and 19:10, the hours the university works.']);
        $put(['start_time' => '07:00', 'end_time' => '08:30'])->assertStatus(422)
            ->assertExactJson(['detail' => 'Classes are between 08:00 and 19:10, the hours the university works.']);
        $put(['day_of_week' => 'Funday'])->assertStatus(422)->assertExactJson(['detail' => "Unrecognised day: 'Funday'"]);
        $put(['day_of_week' => 'Sunday'])->assertStatus(422)->assertExactJson(['detail' => 'There are no classes on Saturday or Sunday']);
        $put(['day_of_week' => 'sun'])->assertStatus(422)->assertExactJson(['detail' => 'There are no classes on Saturday or Sunday']);
        $put(['day_of_week' => 'Saturday'])->assertStatus(422)->assertExactJson(['detail' => 'There are no classes on Saturday or Sunday']);
        $put(['course_id' => 99999])->assertStatus(422)->assertExactJson(['detail' => 'Course not found']);
        $put(['teacher_id' => 99999])->assertStatus(422)->assertExactJson(['detail' => 'Teacher not found']);
        $put(['room_id' => 99999])->assertStatus(422)->assertExactJson(['detail' => 'Room not found']);
        $put(['section_id' => 99999])->assertStatus(422)->assertExactJson(['detail' => 'Section not found']);
        $put(['start_time' => 'noon'])->assertStatus(422);
        $this->postJson('/api/timetable', ['section_id' => $this->a->id])->assertStatus(422);
        $this->putJson('/api/timetable/99999', ['day_of_week' => 'Friday'])->assertNotFound();
        $this->assertSame(['Monday', '08:00:00'], [$this->monday->fresh()->day_of_week, $this->monday->fresh()->start_time]);
    }

    public function test_a_class_can_end_when_the_university_closes(): void
    {
        $this->asRole('admin');   // changing or removing a class is an admin's

        $this->putJson("/api/timetable/{$this->monday->id}", ['start_time' => '18:20', 'end_time' => '19:10'])->assertOk();
        $this->assertSame('19:10:00', $this->monday->fresh()->end_time);
    }

    // ------------------------------------------------------------ an upload that replaces

    public function test_replace_removes_the_departments_old_classes_first(): void
    {
        $old = $this->entry(['section_id' => $this->b->id, 'course_id' => $this->dld->id, 'teacher_id' => $this->abbas->id,
            'day_of_week' => 'Thursday', 'start_time' => '08:00:00', 'end_time' => '08:50:00']);
        SwapRequest::create(['requester_teacher_id' => $this->qazi->id, 'entry_id' => $this->monday->id, 'target_entry_id' => $old->id, 'status' => 'pending']);
        $csClass = $this->entry(['section_id' => $this->csSection->id, 'course_id' => $this->dld->id, 'day_of_week' => 'Monday',
            'start_time' => '10:00:00', 'end_time' => '11:00:00']);
        $this->asRole('admin');   // R8/Q5: live is an admin's; a coordinator's goes to a draft (TimetableDraftTest)
        $upload = fn (array $fields, string $bytes) => $this->post('/api/timetable/import',
            ['department_code' => 'SE', ...$fields, 'file' => UploadedFile::fake()->createWithContent('se.xlsx', $bytes)], ['Accept' => 'application/json']);

        // the check says how many go, and removes nothing
        $check = $upload(['replace' => 'true'], Workbooks::apiFlat())->assertOk()->json();
        $this->assertSame([true, true, 2, 0], [$check['dry_run'], $check['replace'], $check['entries_to_remove'], $check['entries_removed']]);
        $this->assertSame(3, TimetableEntry::count());

        // a file with nothing valid in it removes nothing either
        $empty = Workbooks::xlsx(['BSSE-4A' => [['Day', 'Time', 'Course', 'Teacher', 'Room'], ['Monday', 'bad', 'X', 'Y', 'Z']]]);
        $upload(['replace' => 'true', 'dry_run' => 'false'], $empty)->assertOk()->assertJsonPath('entries_removed', 0);
        $this->assertSame(3, TimetableEntry::count());

        $saved = $upload(['replace' => 'true', 'dry_run' => 'false'], Workbooks::apiFlat())->assertOk()->json();
        $this->assertSame([2, 1, 2], [$saved['entries_removed'], $saved['swaps_removed'], $saved['entries_created']]);
        $this->assertNull($this->monday->fresh());
        $this->assertNull($old->fresh());
        $this->assertNotNull($csClass->fresh(), "another department's classes stay");
        $this->assertSame(0, SwapRequest::count());
        $this->assertSame(3, TimetableEntry::count());   // CS's one + the file's two

        // without replace, nothing goes (as before)
        $again = $upload(['dry_run' => 'false'], Workbooks::apiFlat())->assertOk()->json();
        $this->assertSame([false, 0, 0, 2], [$again['replace'], $again['entries_removed'], $again['entries_created'], $again['entries_skipped_existing']]);
        $this->assertSame(0, $again['sections_removed']);
    }

    public function test_replace_leaves_the_department_with_only_what_the_new_file_uses(): void
    {
        // The new file's section is already there and has a makeup booked: it stays, and so do the
        // course, teacher and room of that makeup, though the file doesn't use them.
        $kept = Section::factory()->create(['name' => 'BSSE-4A', 'department_id' => $this->se->id]);
        $oldRoom = Room::factory()->create(['name' => 'Old Room', 'department_id' => $this->se->id]);
        MakeupClass::create(['course_id' => $this->dld->id, 'section_id' => $kept->id, 'teacher_id' => $this->abbas->id,
            'room_id' => $oldRoom->id, 'day_of_week' => 'Wednesday', 'start_time' => '09:00:00', 'end_time' => '10:00:00', 'status' => 'scheduled']);
        // A makeup of a section that goes, goes with it.
        MakeupClass::create(['course_id' => $this->web->id, 'section_id' => $this->a->id, 'teacher_id' => $this->qazi->id,
            'room_id' => $this->r9->id, 'day_of_week' => 'Tuesday', 'start_time' => '09:00:00', 'end_time' => '10:00:00', 'status' => 'scheduled']);
        $unused = Course::factory()->create(['code' => 'GONE', 'title' => 'Nobody teaches it', 'department_id' => $this->se->id]);
        $emailed = Teacher::factory()->create(['name' => 'Ms. On Leave', 'department_id' => $this->se->id, 'email' => 'leave@numl.edu.pk']);
        $oldTeacher = Teacher::factory()->create(['name' => 'Mr. Left', 'department_id' => $this->se->id]);
        $goneRoom = Room::factory()->create(['name' => 'Gone Room', 'department_id' => $this->se->id]);
        $csTeacher = Teacher::factory()->create(['name' => 'CS Only', 'department_id' => $this->cs->id]);
        $csRoom = Room::factory()->create(['name' => 'CS Room', 'department_id' => $this->cs->id]);
        $this->asRole('admin');   // R8/Q5: live is an admin's; a coordinator's goes to a draft (TimetableDraftTest)
        $upload = fn (string $dryRun) => $this->post('/api/timetable/import', ['department_code' => 'SE', 'replace' => 'true',
            'dry_run' => $dryRun, 'file' => UploadedFile::fake()->createWithContent('se.xlsx', Workbooks::apiFlat())], ['Accept' => 'application/json']);

        // the check names the sections that go and counts their students
        $check = $upload('true')->assertOk()->json();
        $this->assertSame(['BSSE - B35 V-A-Mor', 'BSSE - B35 V-B-Mor'], $check['sections_to_remove']);
        $this->assertSame([1, 0], [$check['students_to_reassign'], $check['sections_removed']]);
        $this->assertSame(4, Section::count());

        $saved = $upload('false')->assertOk()->json();
        $this->assertSame(
            ['sections_removed' => 2, 'students_unassigned' => 1, 'makeups_removed' => 1, 'courses_removed' => 2, 'teachers_removed' => 1, 'rooms_removed' => 1],
            array_intersect_key($saved, array_flip(['sections_removed', 'students_unassigned', 'makeups_removed', 'courses_removed', 'teachers_removed', 'rooms_removed'])));

        // SE: the file's section only; its student must pick again
        $this->assertSame(['BSSE-4A'], Section::where('department_id', $this->se->id)->pluck('name')->all());
        $this->assertNull($this->student->fresh()->section_id);
        $this->assertSame(1, MakeupClass::count());
        // courses: WEBENG and GONE go; DLD (the makeup's) stays
        $this->assertNull($this->web->fresh());
        $this->assertNull($unused->fresh());
        $this->assertNotNull($this->dld->fresh());
        // teachers: only the one nothing needs goes (Qazi has an account, Abbas the makeup)
        $this->assertNull($oldTeacher->fresh());
        foreach ([$this->qazi, $this->abbas, $emailed, $csTeacher] as $t) {
            $this->assertNotNull($t->fresh(), $t->name.' stays');
        }
        // rooms: SE's unused one goes; the makeup's, shared ones and CS's stay
        $this->assertNull($goneRoom->fresh());
        foreach ([$oldRoom, $this->r9, $this->lab, $csRoom] as $r) {
            $this->assertNotNull($r->fresh(), $r->name.' stays');
        }
        // the other department is untouched
        $this->assertNotNull($this->csSection->fresh());
    }

    private function entry(array $fields): TimetableEntry
    {
        return TimetableEntry::factory()->create(['teacher_id' => null, 'room_id' => null, ...$fields]);
    }
}
