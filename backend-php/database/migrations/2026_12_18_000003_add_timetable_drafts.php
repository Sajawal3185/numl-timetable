<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

// Timetable drafts (web_hod.docx R8-R22; answers of 18 Dec Q2, Q3, Q5). Every
// change a coordinator makes, an upload or one class by hand, goes to their
// department's draft; the HOD (or an admin) approves it, which makes it live, or
// rejects it with a note. Live (timetable_entries) is not touched until then.
//
//  timetable_drafts        one department's draft. status: draft (being edited),
//                          pending (sent to the HOD), rejected (back with a note,
//                          editable again), approved, discarded. At most one of
//                          draft/pending/rejected per department (Q3): kept by the
//                          code under a lock on the department's row.
//                          base_fingerprint: live as it was when the draft started;
//                          approval refuses (409) a draft whose live has changed.
//                          replaces: an upload with replace=true went into it, so the
//                          department is cleaned up (DepartmentCleanup) when it goes live.
//  timetable_draft_entries the draft's classes. source_entry_id: the live class it
//                          was copied from (NULL: new). source: live (copied, untouched),
//                          import (from an upload), edit (added or changed by hand;
//                          re-checked for clashes when approved).
//  notifications.type      gets timetable_submitted / _approved / _rejected.
return new class extends Migration
{
    private const OLD_TYPES = ['schedule_changed', 'swap_requested', 'swap_approved', 'swap_rejected', 'makeup_added', 'makeup_rejected'];

    private const NEW_TYPES = ['timetable_submitted', 'timetable_approved', 'timetable_rejected'];

    public function up(): void
    {
        Schema::create('timetable_drafts', function (Blueprint $table) {
            $table->id();
            $table->foreignId('department_id')->constrained('departments')->cascadeOnDelete();
            $table->string('status', 12)->default('draft');
            $table->boolean('replaces')->default(false);
            $table->string('base_fingerprint', 64);
            $table->foreignId('created_by')->nullable()->constrained('users')->nullOnDelete();
            $table->foreignId('submitted_by')->nullable()->constrained('users')->nullOnDelete();
            $table->dateTime('submitted_at')->nullable();
            $table->foreignId('decided_by')->nullable()->constrained('users')->nullOnDelete();
            $table->dateTime('decided_at')->nullable();
            $table->text('decision_note')->nullable();
            $table->dateTime('created_at')->useCurrent();
            $table->dateTime('updated_at')->nullable();
            $table->index(['department_id', 'status'], 'ix_timetable_drafts_dept_status');
        });

        Schema::create('timetable_draft_entries', function (Blueprint $table) {
            $table->id();
            $table->foreignId('draft_id')->constrained('timetable_drafts')->cascadeOnDelete();
            $table->foreignId('source_entry_id')->nullable()->constrained('timetable_entries')->nullOnDelete();
            $table->string('source', 10)->default('live');
            $table->string('term', 40)->default('Fall 2026');
            $table->foreignId('section_id')->constrained('sections')->cascadeOnDelete();
            // cascade, not restrict like live: a draft never stops a course being removed
            $table->foreignId('course_id')->constrained('courses')->cascadeOnDelete();
            $table->foreignId('teacher_id')->nullable()->constrained('teachers')->nullOnDelete();
            $table->foreignId('room_id')->nullable()->constrained('rooms')->nullOnDelete();
            $table->string('day_of_week', 10);
            $table->time('start_time');
            $table->time('end_time');
            $table->string('group_label', 20)->default('');
            $table->string('elective_group', 64)->nullable();
            $table->unique(['draft_id', 'term', 'section_id', 'course_id', 'day_of_week', 'start_time', 'end_time', 'group_label'],
                'uq_draft_entries_slot');
        });

        if (DB::getDriverName() === 'mysql') {
            DB::statement("ALTER TABLE timetable_drafts ADD CONSTRAINT ck_timetable_drafts_status CHECK (status COLLATE utf8mb4_bin IN ('draft', 'pending', 'rejected', 'approved', 'discarded'))");
            DB::statement("ALTER TABLE timetable_draft_entries ADD CONSTRAINT ck_draft_entries_source CHECK (source COLLATE utf8mb4_bin IN ('live', 'import', 'edit'))");
            DB::statement("ALTER TABLE timetable_draft_entries ADD CONSTRAINT ck_draft_entries_weekday CHECK (day_of_week COLLATE utf8mb4_bin IN ('Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'))");
            DB::statement('ALTER TABLE timetable_draft_entries ADD CONSTRAINT ck_draft_entries_end_after_start CHECK (end_time > start_time)');
        }

        Schema::table('notifications', function (Blueprint $table) {
            $table->enum('type', [...self::OLD_TYPES, ...self::NEW_TYPES])->change();
        });
    }

    public function down(): void
    {
        // Fails while timetable_* notifications exist: remove them first.
        Schema::table('notifications', function (Blueprint $table) {
            $table->enum('type', self::OLD_TYPES)->change();
        });
        Schema::dropIfExists('timetable_draft_entries');
        Schema::dropIfExists('timetable_drafts');
    }
};
