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
use Illuminate\Http\UploadedFile;
use Illuminate\Testing\TestResponse;
use Tests\Support\Workbooks;
use Tests\TestCase;

/**
 * Timetable drafts and the HOD's review (web_hod.docx R5, R8-R22; answers of
 * 18 Dec Q2, Q3, Q5):
 *   - every change a coordinator makes (an upload, one class by hand) goes to
 *     the department's one open draft, a copy of live; live is untouched (R8, R21);
 *   - the coordinator submits it (R9); the HOD is told (R10), sees it (R11) and
 *     approves it, which makes it live (R12-R14), or rejects it with a note
 *     the coordinator reads, edits and resubmits (R15-R17);
 *   - only the department's HOD, or an admin (Q5), decides; once (R18-R20);
 *   - teachers and students never see a draft (R22); the HOD changes none (R5);
 *   - a draft started before live changed is refused (409) and started again (Q3).
 *
 * SE: sections A and B; teacher Mr. Qazi (account), HOD Ms. Sara and
 * coordinator Mr. Kamran (both teach). CS: one section, its own HOD.
 */
class TimetableDraftTest extends TestCase
{
    private Department $se;

    private Department $cs;

    private Section $a;

    private Section $b;

    private Section $csSection;

    private Course $web;

    private Course $dld;

    /** @var array<string, User> */
    private array $u;

    /** @var array<string, Teacher> */
    private array $t;

    private Room $r9;

    private Room $lab;

    private TimetableEntry $monday;

    private TimetableEntry $tuesday;

    private TimetableEntry $wednesday;

    protected function setUp(): void
    {
        parent::setUp();

        $this->se = Department::factory()->create(['code' => 'SE', 'name' => 'Software Engineering']);
        $this->cs = Department::factory()->create(['code' => 'CS', 'name' => 'Computer Science']);
        $this->a = Section::factory()->create(['name' => 'BSSE-5A', 'department_id' => $this->se->id]);
        $this->b = Section::factory()->create(['name' => 'BSSE-5B', 'department_id' => $this->se->id]);
        $this->csSection = Section::factory()->create(['name' => 'BSCS-3A', 'department_id' => $this->cs->id]);
        $this->web = Course::factory()->create(['code' => 'WEBENG', 'title' => 'Web Engineering', 'department_id' => $this->se->id]);
        $this->dld = Course::factory()->create(['code' => 'DLD', 'title' => 'Digital Logic', 'department_id' => $this->se->id]);
        $this->u = [
            'qazi' => User::factory()->teacher()->create(['name' => 'Mr. Qazi', 'department_id' => $this->se->id]),
            'sara' => User::factory()->hod()->create(['name' => 'Ms. Sara', 'department_id' => $this->se->id]),
            'kamran' => User::factory()->coordinator()->create(['name' => 'Mr. Kamran', 'department_id' => $this->se->id]),
            'cs_hod' => User::factory()->hod()->create(['name' => 'Dr. Hina', 'department_id' => $this->cs->id]),
            'cs_coordinator' => User::factory()->coordinator()->create(['department_id' => $this->cs->id]),
            'student' => User::factory()->student()->create(['department_id' => $this->se->id, 'section_id' => $this->a->id]),
            'admin' => User::factory()->admin()->create(['name' => 'Admin']),
        ];
        foreach (['qazi', 'sara', 'kamran'] as $who) {
            $this->t[$who] = Teacher::factory()->create(['name' => $this->u[$who]->name, 'department_id' => $this->se->id, 'user_id' => $this->u[$who]->id]);
        }
        $this->r9 = Room::factory()->create(['name' => 'Room 9', 'capacity' => 50]);
        $this->lab = Room::factory()->create(['name' => 'SE Lab', 'capacity' => 50]);
        $this->monday = $this->live($this->a, $this->web, 'qazi', $this->r9, 'Monday');
        $this->tuesday = $this->live($this->b, $this->dld, 'sara', $this->lab, 'Tuesday');
        $this->wednesday = $this->live($this->b, $this->web, 'kamran', $this->r9, 'Wednesday');
    }

    // ------------------------------------------------------------ R8, R21: a draft, live untouched

    public function test_a_coordinator_starts_a_draft_copied_from_live_and_only_one(): void
    {
        $before = $this->liveRows();
        $r = $this->as('kamran')->postJson('/api/timetable-drafts', ['department_id' => $this->se->id])->assertCreated();
        $this->assertSame(['draft', $this->se->id, 'SE', $this->u['kamran']->id, 3], [$r->json('status'), $r->json('department_id'),
            $r->json('department_code'), $r->json('created_by'), $r->json('entry_count')]);
        $this->assertEqualsCanonicalizing([$this->monday->id, $this->tuesday->id, $this->wednesday->id],
            array_column($r->json('entries'), 'source_entry_id'));
        $this->assertSame(['live'], array_values(array_unique(array_column($r->json('entries'), 'source'))));
        $this->assertSame(['added' => 0, 'changed' => 0, 'removed' => 0], $r->json('changes'));

        // one open draft per department (Q3)
        $this->as('kamran')->postJson('/api/timetable-drafts', ['department_id' => $this->se->id])->assertStatus(409)
            ->assertExactJson(['detail' => "SE already has an open timetable draft (#{$r->json('id')}). Finish or discard it first."]);
        // and only their own department's
        $this->as('kamran')->postJson('/api/timetable-drafts', ['department_id' => $this->cs->id])->assertForbidden()
            ->assertExactJson(['detail' => "You can only change your own department's timetable"]);
        $this->assertSame($before, $this->liveRows());
    }

    public function test_coordinator_import_goes_to_the_draft_and_live_is_unchanged(): void
    {
        $before = $this->liveRows();
        $first = $this->as('kamran')->upload(['department_code' => 'SE', 'dry_run' => 'false'])->assertOk()->json();
        $this->assertIsInt($first['draft_id']);
        $this->assertSame([2, 0], [$first['entries_created'], $first['entries_removed']]);
        $this->assertSame($before, $this->liveRows());   // not live

        $draft = $this->as('kamran')->getJson("/api/timetable-drafts/{$first['draft_id']}")->assertOk();
        $this->assertSame(5, $draft->json('entry_count'));   // the 3 live classes and the file's 2
        $this->assertSame(['added' => 2, 'changed' => 0, 'removed' => 0], $draft->json('changes'));
        $this->assertSame(2, collect($draft->json('entries'))->where('source', 'import')->count());

        // the same file again: nothing new; with replace the draft keeps only the file's classes
        $again = $this->as('kamran')->upload(['department_code' => 'SE', 'dry_run' => 'false'])->assertOk()->json();
        $this->assertSame([$first['draft_id'], 0, 2], [$again['draft_id'], $again['entries_created'], $again['entries_skipped_existing']]);
        $replaced = $this->as('kamran')->upload(['department_code' => 'SE', 'dry_run' => 'false', 'replace' => 'true'])->assertOk()->json();
        $this->assertSame([2, 5], [$replaced['entries_created'], $replaced['entries_removed']]);
        $draft = $this->as('kamran')->getJson("/api/timetable-drafts/{$first['draft_id']}")->assertOk();
        $this->assertSame([2, true, ['added' => 2, 'changed' => 0, 'removed' => 3]],
            [$draft->json('entry_count'), $draft->json('replaces'), $draft->json('changes')]);
        $this->assertSame($before, $this->liveRows());

        // a preview (dry run) still saves nothing anywhere
        $this->as('kamran')->upload(['department_code' => 'SE'])->assertOk()->assertJsonPath('entries_created', 0);
        $this->assertSame(2, $this->as('kamran')->getJson("/api/timetable-drafts/{$first['draft_id']}")->json('entry_count'));
    }

    public function test_one_class_by_hand_in_the_draft(): void
    {
        $before = $this->liveRows();
        $draft = $this->start();
        $copy = $this->copyOf($draft, $this->monday);

        // change: moved to Friday
        $this->as('kamran')->putJson("/api/timetable-drafts/$draft/entries/$copy", ['day_of_week' => 'fri'])->assertOk()
            ->assertJsonPath('day_of_week', 'Friday')->assertJsonPath('source', 'edit')->assertJsonPath('source_entry_id', $this->monday->id);
        // add
        $new = $this->as('kamran')->postJson("/api/timetable-drafts/$draft/entries", ['section_id' => $this->a->id, 'course_id' => $this->dld->id,
            'teacher_id' => $this->t['sara']->id, 'room_id' => $this->lab->id, 'day_of_week' => 'Thursday', 'start_time' => '10:00', 'end_time' => '10:50'])
            ->assertCreated()->assertJsonPath('source', 'edit')->assertJsonPath('source_entry_id', null)->json('id');
        // remove
        $this->as('kamran')->deleteJson("/api/timetable-drafts/$draft/entries/".$this->copyOf($draft, $this->wednesday))->assertNoContent();

        $this->assertSame(['added' => 1, 'changed' => 1, 'removed' => 1], $this->as('kamran')->getJson("/api/timetable-drafts/$draft")->json('changes'));
        $this->assertSame($before, $this->liveRows());
        $this->assertSame(0, Notification::count());   // nobody is told about a draft

        // a clash inside the draft is refused by name, like a live change
        $this->as('kamran')->postJson("/api/timetable-drafts/$draft/entries", ['section_id' => $this->b->id, 'course_id' => $this->web->id,
            'teacher_id' => $this->t['sara']->id, 'room_id' => $this->r9->id, 'day_of_week' => 'Thursday', 'start_time' => '10:30', 'end_time' => '11:20'])
            ->assertStatus(409)->assertExactJson(['detail' => 'Ms. Sara already teaches DLD for BSSE-5A on Thursday 10:00-10:50.']);
        // and with another department's live class
        $this->csLive($this->r9, 'Thursday', '12:00:00', '12:50:00');
        $this->as('kamran')->putJson("/api/timetable-drafts/$draft/entries/$new", ['room_id' => $this->r9->id, 'start_time' => '12:00', 'end_time' => '12:50'])
            ->assertStatus(409)->assertExactJson(['detail' => 'Room 9 is already used by DLD for BSCS-3A on Thursday 12:00-12:50.']);
        // the class Mr. Qazi left on Monday is free in the draft, though still taken in live
        $this->as('kamran')->postJson("/api/timetable-drafts/$draft/entries", ['section_id' => $this->b->id, 'course_id' => $this->dld->id,
            'teacher_id' => $this->t['qazi']->id, 'room_id' => $this->r9->id, 'day_of_week' => 'Monday', 'start_time' => '08:00', 'end_time' => '08:50'])
            ->assertCreated();

        // another department's section, a bad time, a class of another draft
        $this->as('kamran')->putJson("/api/timetable-drafts/$draft/entries/$new", ['section_id' => $this->csSection->id])->assertForbidden()
            ->assertExactJson(['detail' => "You can only change your own department's timetable"]);
        $this->as('kamran')->putJson("/api/timetable-drafts/$draft/entries/$new", ['end_time' => '09:00'])->assertStatus(422)
            ->assertExactJson(['detail' => 'The end time must be after the start time, both within the day.']);
        $this->as('kamran')->putJson("/api/timetable-drafts/$draft/entries/999999", ['day_of_week' => 'Friday'])->assertNotFound()
            ->assertExactJson(['detail' => 'Class not found in this draft']);
        $this->as('cs_coordinator')->putJson("/api/timetable-drafts/$draft/entries/$new", ['day_of_week' => 'Friday'])->assertForbidden();
    }

    // ------------------------------------------------------------ R9, R10, R11, R22

    public function test_coordinator_submits_own_department_only_and_the_hod_is_told(): void
    {
        $draft = $this->start();
        foreach (['qazi', 'student', 'sara', 'cs_hod'] as $who) {   // R5: not the HOD either
            $this->as($who)->postJson("/api/timetable-drafts/$draft/submit")->assertForbidden()->assertExactJson(['detail' => Roles::DENIED]);
        }
        $this->as('cs_coordinator')->postJson("/api/timetable-drafts/$draft/submit")->assertForbidden()
            ->assertExactJson(['detail' => "You can only change your own department's timetable"]);

        $r = $this->as('kamran')->postJson("/api/timetable-drafts/$draft/submit")->assertOk();
        $this->assertSame(['pending', $this->u['kamran']->id, 'Mr. Kamran'], [$r->json('status'), $r->json('submitted_by'), $r->json('submitted_by_name')]);
        $this->assertNotNull($r->json('submitted_at'));
        // R10: the SE HOD only
        $this->assertSame([[$this->u['sara']->id, 'timetable_submitted', "Mr. Kamran sent the SE timetable for your approval (draft #$draft)."]],
            Notification::orderBy('id')->get()->map(fn ($n) => [$n->user_id, $n->type, $n->message])->all());

        // pending: it can't be changed or sent again
        $this->as('kamran')->postJson("/api/timetable-drafts/$draft/submit")->assertStatus(409)
            ->assertExactJson(['detail' => "This draft is waiting for the HOD's decision"]);
        $this->as('kamran')->deleteJson("/api/timetable-drafts/$draft/entries/".$this->copyOf($draft, $this->monday))->assertStatus(409)
            ->assertExactJson(['detail' => "This draft is waiting for the HOD's decision"]);
        $this->as('kamran')->upload(['department_code' => 'SE', 'dry_run' => 'false'])->assertStatus(409)
            ->assertExactJson(['detail' => "This draft is waiting for the HOD's decision"]);
        $this->assertSame(3, TimetableEntry::count());   // R21
    }

    public function test_the_hod_views_their_own_departments_draft_and_nobody_else_does(): void
    {
        $draft = $this->start();
        $this->as('kamran')->postJson("/api/timetable-drafts/$draft/submit")->assertOk();

        $list = $this->as('sara')->getJson('/api/timetable-drafts?status=pending')->assertOk();
        $this->assertSame([[$draft, 'pending', 'SE']], array_map(fn ($d) => [$d['id'], $d['status'], $d['department_code']], $list->json()));
        $this->assertCount(3, $this->as('sara')->getJson("/api/timetable-drafts/$draft")->assertOk()->json('entries'));
        $this->assertCount(1, $this->as('admin')->getJson('/api/timetable-drafts?status=pending')->json());

        // another department's HOD and coordinator: not in their list, 403 on it
        $this->assertSame([], $this->as('cs_hod')->getJson('/api/timetable-drafts')->assertOk()->json());
        $this->as('cs_hod')->getJson("/api/timetable-drafts/$draft")->assertForbidden()
            ->assertExactJson(['detail' => "You can only see your own department's timetable drafts"]);
        $this->as('cs_coordinator')->getJson("/api/timetable-drafts/$draft")->assertForbidden();
        $this->as('cs_hod')->getJson("/api/timetable-drafts?department_id={$this->se->id}")->assertForbidden();
        // R22: teachers and students never
        foreach (['qazi', 'student'] as $who) {
            $this->as($who)->getJson('/api/timetable-drafts')->assertForbidden()->assertExactJson(['detail' => Roles::DENIED]);
            $this->as($who)->getJson("/api/timetable-drafts/$draft")->assertForbidden();
        }
        // ... and live still shows the old week to them
        $this->assertSame('Monday', collect($this->as('qazi')->getJson("/api/timetable?teacher_id={$this->t['qazi']->id}")->json())->first()['day_of_week']);
        $this->as('sara')->getJson('/api/timetable-drafts?status=nonsense')->assertStatus(422);
    }

    // ------------------------------------------------------------ R12-R14: approve

    public function test_approve_publishes_the_draft(): void
    {
        // an approved swap's record stays with its class
        $swap = SwapRequest::create(['requester_teacher_id' => $this->t['qazi']->id, 'entry_id' => $this->tuesday->id,
            'target_entry_id' => $this->wednesday->id, 'status' => 'approved']);
        $draft = $this->start();
        $this->as('kamran')->putJson("/api/timetable-drafts/$draft/entries/".$this->copyOf($draft, $this->monday), ['day_of_week' => 'Friday'])->assertOk();
        $this->as('kamran')->postJson("/api/timetable-drafts/$draft/entries", ['section_id' => $this->a->id, 'course_id' => $this->dld->id,
            'teacher_id' => $this->t['kamran']->id, 'room_id' => $this->lab->id, 'day_of_week' => 'Thursday', 'start_time' => '10:00', 'end_time' => '10:50'])->assertCreated();
        $this->as('kamran')->postJson("/api/timetable-drafts/$draft/submit")->assertOk();
        Notification::query()->delete();

        $r = $this->as('sara')->postJson("/api/timetable-drafts/$draft/approve")->assertOk();
        $this->assertSame(['approved', $this->u['sara']->id, 'Ms. Sara'], [$r->json('status'), $r->json('decided_by'), $r->json('decided_by_name')]);

        // live is the draft now; the copied classes keep their ids (and their swap's record)
        $this->assertSame('Friday', $this->monday->fresh()->day_of_week);
        $this->assertSame(4, TimetableEntry::count());
        $this->assertNotNull(SwapRequest::find($swap->id));
        // R13, R14: the teacher's, the HOD's and the coordinator's own weeks show it
        $mine = fn ($who) => collect($this->as($who)->getJson("/api/timetable?teacher_id={$this->t[$who]->id}")->json())->pluck('day_of_week')->sort()->values()->all();
        $this->assertSame(['Friday'], $mine('qazi'));
        $this->assertSame(['Tuesday'], $mine('sara'));
        $this->assertSame(['Thursday', 'Wednesday'], $mine('kamran'));

        // the coordinator is told; the teachers and students whose classes changed too
        $notes = Notification::orderBy('id')->get()->map(fn ($n) => [$n->user_id, $n->type])->all();
        $this->assertContains([$this->u['kamran']->id, 'timetable_approved'], $notes);
        $this->assertContains([$this->u['qazi']->id, 'schedule_changed'], $notes);
        $this->assertContains([$this->u['student']->id, 'schedule_changed'], $notes);
        $this->assertNotContains([$this->u['sara']->id, 'schedule_changed'], $notes);   // her class didn't change
        $this->assertSame("Your SE timetable (draft #$draft) was approved by Ms. Sara and is now live.",
            Notification::where('type', 'timetable_approved')->value('message'));
    }

    public function test_a_replacing_upload_cleans_the_department_up_when_approved(): void
    {
        $draft = $this->as('kamran')->upload(['department_code' => 'SE', 'dry_run' => 'false', 'replace' => 'true'])->assertOk()->json('draft_id');
        $this->as('kamran')->postJson("/api/timetable-drafts/$draft/submit")->assertOk();
        $this->assertNotNull(Section::find($this->a->id));   // nothing removed before the decision
        $this->as('sara')->postJson("/api/timetable-drafts/$draft/approve")->assertOk();

        $this->assertSame(['BSSE-4A'], Section::where('department_id', $this->se->id)->pluck('name')->all());
        $this->assertSame(2, TimetableEntry::count());
        $this->assertNull($this->u['student']->fresh()->section_id);   // picks their section again, as a live replace does
    }

    public function test_two_classes_trading_places_are_published(): void
    {
        // same section and course on Monday and Tuesday: swapping them would break
        // the unique key half way through a naive update
        $other = $this->live($this->a, $this->web, 'qazi', $this->r9, 'Tuesday');
        $draft = $this->start();
        $x = $this->copyOf($draft, $this->monday);
        $y = $this->copyOf($draft, $other);
        $this->as('kamran')->putJson("/api/timetable-drafts/$draft/entries/$x", ['day_of_week' => 'Wednesday', 'start_time' => '14:00', 'end_time' => '14:50'])->assertOk();
        $this->as('kamran')->putJson("/api/timetable-drafts/$draft/entries/$y", ['day_of_week' => 'Monday'])->assertOk();
        $this->as('kamran')->putJson("/api/timetable-drafts/$draft/entries/$x", ['day_of_week' => 'Tuesday', 'start_time' => '08:00', 'end_time' => '08:50'])->assertOk();
        $this->as('kamran')->postJson("/api/timetable-drafts/$draft/submit")->assertOk();
        $this->as('sara')->postJson("/api/timetable-drafts/$draft/approve")->assertOk();

        $this->assertSame(['Tuesday', 'Fall 2026'], [$this->monday->fresh()->day_of_week, $this->monday->fresh()->term]);
        $this->assertSame(['Monday', 'Fall 2026'], [$other->fresh()->day_of_week, $other->fresh()->term]);
    }

    // ------------------------------------------------------------ R15-R17: reject, note, resubmit

    public function test_reject_needs_a_note_keeps_live_and_the_coordinator_reads_it_and_resubmits(): void
    {
        $before = $this->liveRows();
        $draft = $this->start();
        $this->as('kamran')->postJson("/api/timetable-drafts/$draft/submit")->assertOk();
        Notification::query()->delete();

        $this->as('sara')->postJson("/api/timetable-drafts/$draft/reject")->assertStatus(422);
        $this->as('sara')->postJson("/api/timetable-drafts/$draft/reject", ['note' => '   '])->assertStatus(422);
        $r = $this->as('sara')->postJson("/api/timetable-drafts/$draft/reject", ['note' => 'BSSE-5B has two labs on Tuesday'])->assertOk();
        $this->assertSame(['rejected', 'BSSE-5B has two labs on Tuesday'], [$r->json('status'), $r->json('decision_note')]);
        $this->assertSame($before, $this->liveRows());

        // R16: the coordinator sees the note, in the draft and as a notification
        $this->assertSame('BSSE-5B has two labs on Tuesday', $this->as('kamran')->getJson("/api/timetable-drafts/$draft")->json('decision_note'));
        $this->assertSame([[$this->u['kamran']->id, 'timetable_rejected', "Ms. Sara rejected your SE timetable (draft #$draft): BSSE-5B has two labs on Tuesday"]],
            Notification::get()->map(fn ($n) => [$n->user_id, $n->type, $n->message])->all());

        // R17: edited and sent again; the HOD is told again
        $this->as('kamran')->putJson("/api/timetable-drafts/$draft/entries/".$this->copyOf($draft, $this->tuesday), ['day_of_week' => 'Friday'])->assertOk();
        $this->as('kamran')->postJson("/api/timetable-drafts/$draft/submit")->assertOk()->assertJsonPath('status', 'pending');
        $this->assertSame(1, Notification::where('type', 'timetable_submitted')->where('user_id', $this->u['sara']->id)->count());
        $this->as('sara')->postJson("/api/timetable-drafts/$draft/approve")->assertOk();
        $this->assertSame('Friday', $this->tuesday->fresh()->day_of_week);
    }

    // ------------------------------------------------------------ R18-R20, R5, Q5

    public function test_only_the_departments_hod_or_an_admin_decides_and_only_once(): void
    {
        $draft = $this->start();
        $this->as('sara')->postJson("/api/timetable-drafts/$draft/approve")->assertStatus(409)
            ->assertExactJson(['detail' => 'This draft has not been submitted']);
        $this->as('kamran')->postJson("/api/timetable-drafts/$draft/submit")->assertOk();

        // R18: another department's HOD
        $this->as('cs_hod')->postJson("/api/timetable-drafts/$draft/approve")->assertForbidden()
            ->assertExactJson(['detail' => "You can only decide your own department's timetable"]);
        $this->as('cs_hod')->postJson("/api/timetable-drafts/$draft/reject", ['note' => 'no'])->assertForbidden();
        // R19: the coordinator (their own draft), a teacher, a student
        foreach (['kamran', 'cs_coordinator', 'qazi', 'student'] as $who) {
            $this->as($who)->postJson("/api/timetable-drafts/$draft/approve")->assertForbidden()->assertExactJson(['detail' => Roles::DENIED]);
            $this->as($who)->postJson("/api/timetable-drafts/$draft/reject", ['note' => 'no'])->assertForbidden();
        }
        $this->assertSame('pending', $this->as('sara')->getJson("/api/timetable-drafts/$draft")->json('status'));

        // R20: once
        $this->as('sara')->postJson("/api/timetable-drafts/$draft/approve")->assertOk();
        $this->as('sara')->postJson("/api/timetable-drafts/$draft/approve")->assertStatus(409)
            ->assertExactJson(['detail' => 'This draft is already approved']);
        $this->as('admin')->postJson("/api/timetable-drafts/$draft/reject", ['note' => 'late'])->assertStatus(409)
            ->assertExactJson(['detail' => 'This draft is already approved']);
        $this->as('kamran')->postJson("/api/timetable-drafts/$draft/entries", ['section_id' => $this->a->id, 'course_id' => $this->dld->id,
            'day_of_week' => 'Friday', 'start_time' => '08:00', 'end_time' => '08:50'])->assertStatus(409)
            ->assertExactJson(['detail' => 'This draft is already approved']);
        // a new draft can start now
        $this->as('kamran')->postJson('/api/timetable-drafts', ['department_id' => $this->se->id])->assertCreated();
    }

    public function test_an_admin_decides_any_departments_draft(): void   // Q5
    {
        $this->asUser($this->u['cs_hod']);
        $this->u['cs_hod']->forceFill(['role' => Roles::TEACHER])->save();   // CS has no HOD now
        $this->app['auth']->forgetGuards();
        $draft = $this->as('cs_coordinator')->postJson('/api/timetable-drafts', ['department_id' => $this->cs->id])->assertCreated()->json('id');
        $this->as('cs_coordinator')->postJson("/api/timetable-drafts/$draft/entries", ['section_id' => $this->csSection->id, 'course_id' => $this->dld->id,
            'day_of_week' => 'Friday', 'start_time' => '08:00', 'end_time' => '08:50'])->assertCreated();
        $this->as('cs_coordinator')->postJson("/api/timetable-drafts/$draft/submit")->assertOk();
        $this->as('admin')->postJson("/api/timetable-drafts/$draft/approve")->assertOk()->assertJsonPath('decided_by', $this->u['admin']->id);
        $this->assertSame(1, TimetableEntry::where('section_id', $this->csSection->id)->count());
    }

    public function test_the_hod_changes_no_draft(): void   // R5
    {
        $draft = $this->start();
        $copy = $this->copyOf($draft, $this->monday);
        $denied = ['detail' => Roles::DENIED];
        $this->as('sara')->postJson('/api/timetable-drafts', ['department_id' => $this->se->id])->assertForbidden()->assertExactJson($denied);
        $this->as('sara')->postJson("/api/timetable-drafts/$draft/entries", ['section_id' => $this->a->id, 'course_id' => $this->dld->id,
            'day_of_week' => 'Friday', 'start_time' => '08:00', 'end_time' => '08:50'])->assertForbidden()->assertExactJson($denied);
        $this->as('sara')->putJson("/api/timetable-drafts/$draft/entries/$copy", ['day_of_week' => 'Friday'])->assertForbidden()->assertExactJson($denied);
        $this->as('sara')->deleteJson("/api/timetable-drafts/$draft/entries/$copy")->assertForbidden()->assertExactJson($denied);
        $this->as('sara')->postJson("/api/timetable-drafts/$draft/discard")->assertForbidden()->assertExactJson($denied);
        $this->as('sara')->upload(['department_code' => 'SE', 'dry_run' => 'false'])->assertForbidden()->assertExactJson($denied);
        $this->assertSame(['draft', 3], [$this->as('kamran')->getJson("/api/timetable-drafts/$draft")->json('status'),
            $this->as('kamran')->getJson("/api/timetable-drafts/$draft")->json('entry_count')]);
    }

    // ------------------------------------------------------------ Q3: stale drafts

    public function test_a_draft_older_than_live_is_refused_and_started_again(): void
    {
        $draft = $this->start();
        $this->as('kamran')->putJson("/api/timetable-drafts/$draft/entries/".$this->copyOf($draft, $this->monday), ['day_of_week' => 'Friday'])->assertOk();
        $this->as('kamran')->postJson("/api/timetable-drafts/$draft/submit")->assertOk();
        // meanwhile live changes (an admin's edit; an approved swap does the same)
        $this->as('admin')->putJson("/api/timetable/{$this->tuesday->id}", ['day_of_week' => 'Thursday'])->assertOk();

        $this->as('sara')->postJson("/api/timetable-drafts/$draft/approve")->assertStatus(409)->assertExactJson(['detail' =>
            "The live SE timetable changed after this draft was started (for example an approved swap or an admin's change). Discard this draft and start a new one."]);
        $this->assertSame(['Monday', 'Thursday'], [$this->monday->fresh()->day_of_week, $this->tuesday->fresh()->day_of_week]);
        $this->assertSame('pending', $this->as('sara')->getJson("/api/timetable-drafts/$draft")->json('status'));

        // the coordinator discards it and starts again from today's live
        $this->as('kamran')->postJson("/api/timetable-drafts/$draft/discard")->assertOk()->assertJsonPath('status', 'discarded');
        $this->as('kamran')->postJson("/api/timetable-drafts/$draft/discard")->assertStatus(409)->assertExactJson(['detail' => 'This draft is already discarded']);
        $fresh = $this->as('kamran')->postJson('/api/timetable-drafts', ['department_id' => $this->se->id])->assertCreated();
        $this->assertSame('Thursday', collect($fresh->json('entries'))->firstWhere('source_entry_id', $this->tuesday->id)['day_of_week']);
    }

    public function test_approval_rechecks_hand_made_classes_against_what_changed_elsewhere(): void
    {
        $draft = $this->start();
        $this->as('kamran')->postJson("/api/timetable-drafts/$draft/entries", ['section_id' => $this->a->id, 'course_id' => $this->dld->id,
            'teacher_id' => $this->t['qazi']->id, 'room_id' => $this->r9->id, 'day_of_week' => 'Thursday', 'start_time' => '12:00', 'end_time' => '12:50'])->assertCreated();
        $this->as('kamran')->postJson("/api/timetable-drafts/$draft/submit")->assertOk();
        // another department takes Room 9 at that time: SE's live is unchanged, so the draft isn't stale
        $this->csLive($this->r9, 'Thursday', '12:00:00', '12:50:00');

        $r = $this->as('sara')->postJson("/api/timetable-drafts/$draft/approve")->assertStatus(409);
        $this->assertSame('This timetable clashes with classes outside it', $r->json('detail.message'));
        $this->assertSame(['Room 9 is already used by DLD for BSCS-3A on Thursday 12:00-12:50.'], array_column($r->json('detail.conflicts'), 'detail'));
        $this->assertSame(3 + 1, TimetableEntry::count());   // the CS class only
    }

    // ------------------------------------------------------------ helpers

    // ------------------------------------------------------------ attacks (Phase 3 review)

    /** R20: a draft the coordinator withdrew while it waited is decided by nobody, changed by nobody. */
    public function test_a_withdrawn_draft_is_decided_or_changed_by_nobody(): void
    {
        $draft = $this->start();
        $this->as('kamran')->postJson("/api/timetable-drafts/$draft/submit")->assertOk();
        $this->as('kamran')->postJson("/api/timetable-drafts/$draft/submit")->assertStatus(409)
            ->assertExactJson(['detail' => "This draft is waiting for the HOD's decision"]);
        $this->as('kamran')->postJson("/api/timetable-drafts/$draft/discard")->assertOk()->assertJsonPath('status', 'discarded');
        $before = $this->liveRows();

        $gone = ['detail' => 'This draft is already discarded'];
        foreach (['sara', 'admin'] as $who) {
            $this->as($who)->postJson("/api/timetable-drafts/$draft/approve")->assertStatus(409)->assertExactJson($gone);
            $this->as($who)->postJson("/api/timetable-drafts/$draft/reject", ['note' => 'late'])->assertStatus(409)->assertExactJson($gone);
        }
        $this->as('kamran')->postJson("/api/timetable-drafts/$draft/submit")->assertStatus(409)->assertExactJson($gone);
        $this->as('kamran')->postJson("/api/timetable-drafts/$draft/entries", ['section_id' => $this->a->id, 'course_id' => $this->dld->id,
            'day_of_week' => 'Friday', 'start_time' => '08:00', 'end_time' => '08:50'])->assertStatus(409)->assertExactJson($gone);
        $this->assertSame($before, $this->liveRows());
        $this->assertSame('discarded', $this->as('sara')->getJson("/api/timetable-drafts/$draft")->json('status'));
    }

    /** R26, R27: the HOD removes the coordinator; their old token changes nothing in the draft, the new coordinator carries on. */
    public function test_a_removed_coordinators_old_token_changes_no_draft(): void
    {
        $draft = $this->start();
        $token = $this->tokenFor($this->u['kamran']);
        $this->as('sara')->putJson("/api/admin/users/{$this->u['kamran']->id}", ['role' => Roles::TEACHER])->assertOk();
        $this->as('sara')->putJson("/api/admin/users/{$this->u['qazi']->id}", ['role' => Roles::COORDINATOR])->assertOk();

        $this->app['auth']->forgetGuards();
        $denied = ['detail' => Roles::DENIED];
        $this->withToken($token)->postJson("/api/timetable-drafts/$draft/entries", ['section_id' => $this->a->id, 'course_id' => $this->dld->id,
            'day_of_week' => 'Friday', 'start_time' => '08:00', 'end_time' => '08:50'])->assertForbidden()->assertExactJson($denied);
        $this->withToken($token)->postJson("/api/timetable-drafts/$draft/submit")->assertForbidden()->assertExactJson($denied);
        $this->withToken($token)->postJson("/api/timetable-drafts/$draft/discard")->assertForbidden()->assertExactJson($denied);
        $this->withToken($token)->getJson("/api/timetable-drafts/$draft")->assertForbidden()->assertExactJson($denied);
        $this->withToken($token)->postJson('/api/timetable-drafts', ['department_id' => $this->se->id])->assertForbidden()->assertExactJson($denied);

        // the department's draft is the new coordinator's to finish
        $this->as('qazi')->postJson("/api/timetable-drafts/$draft/submit")->assertOk()->assertJsonPath('status', 'pending');
        $this->as('sara')->postJson("/api/timetable-drafts/$draft/approve")->assertOk();
    }

    /** R18, Q5: the HOD and an admin deciding the same draft: the second gets 409, and live is published once. */
    public function test_the_second_decision_on_a_draft_is_refused_and_publishes_nothing(): void
    {
        $draft = $this->start();
        $copy = $this->copyOf($draft, $this->monday);
        $this->as('kamran')->putJson("/api/timetable-drafts/$draft/entries/$copy", ['day_of_week' => 'Thursday'])->assertOk();
        $this->as('kamran')->postJson("/api/timetable-drafts/$draft/submit")->assertOk();

        $this->as('sara')->postJson("/api/timetable-drafts/$draft/approve")->assertOk();
        $after = $this->liveRows();
        $this->as('admin')->postJson("/api/timetable-drafts/$draft/approve")->assertStatus(409)
            ->assertExactJson(['detail' => 'This draft is already approved']);
        $this->assertSame($after, $this->liveRows());
        $this->assertSame('Thursday', $this->monday->fresh()->day_of_week);
        $this->assertSame(1, Notification::where('type', 'timetable_approved')->count());
    }

    private function as(string $who): static
    {
        $this->app['auth']->forgetGuards();

        return $this->asUser($this->u[$who]);
    }

    private function start(): int
    {
        return $this->as('kamran')->postJson('/api/timetable-drafts', ['department_id' => $this->se->id])->assertCreated()->json('id');
    }

    private function copyOf(int $draft, TimetableEntry $entry): int
    {
        return collect($this->as('kamran')->getJson("/api/timetable-drafts/$draft")->json('entries'))->firstWhere('source_entry_id', $entry->id)['id'];
    }

    private function upload(array $fields): TestResponse
    {
        return $this->post('/api/timetable/import', [...$fields, 'file' => UploadedFile::fake()->createWithContent('se.xlsx', Workbooks::apiFlat())],
            ['Accept' => 'application/json']);
    }

    private function live(Section $s, Course $c, string $teacher, Room $room, string $day): TimetableEntry
    {
        return TimetableEntry::factory()->create(['section_id' => $s->id, 'course_id' => $c->id, 'teacher_id' => $this->t[$teacher]->id,
            'room_id' => $room->id, 'day_of_week' => $day, 'start_time' => '08:00:00', 'end_time' => '08:50:00', 'term' => 'Fall 2026']);
    }

    private function csLive(Room $room, string $day, string $start, string $end): TimetableEntry
    {
        return TimetableEntry::factory()->create(['section_id' => $this->csSection->id, 'course_id' => $this->dld->id, 'teacher_id' => null,
            'room_id' => $room->id, 'day_of_week' => $day, 'start_time' => $start, 'end_time' => $end, 'term' => 'Fall 2026']);
    }

    private function liveRows(): array
    {
        return TimetableEntry::orderBy('id')->get()->map(fn ($e) => $e->only(['id', 'section_id', 'course_id', 'teacher_id', 'room_id', 'day_of_week', 'start_time', 'end_time']))->all();
    }
}
