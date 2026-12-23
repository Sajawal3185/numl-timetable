<?php

namespace App\Services;

use App\Exceptions\ApiException;
use App\Models\Department;
use App\Models\MakeupClass;
use App\Models\Section;
use App\Models\SwapRequest;
use App\Models\TimetableDraft;
use App\Models\TimetableDraftEntry;
use App\Models\TimetableEntry;
use App\Models\User;
use App\Services\TimetableImport\DepartmentCleanup;
use App\Support\Fmt;
use App\Support\Roles;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Support\Collection;
use Illuminate\Support\Facades\Log;

/**
 * Timetable drafts (web_hod.docx R8-R22; answers of 18 Dec Q2, Q3, Q5).
 *
 * A draft starts as a copy of the department's live classes. The coordinator
 * changes it (uploads, one class by hand), sends it to the HOD, and the HOD's
 * approval makes it live in one transaction:
 *   - refused (409) if live changed since the draft started (Q3): approving
 *     would silently undo a swap or an admin's fix. The coordinator discards
 *     the draft and starts again;
 *   - the classes added or changed by hand are checked again for clashes with
 *     everything outside the draft (another department may have taken a room);
 *     uploaded classes go live as an admin's upload does, unchecked;
 *   - live is changed class by class, not deleted and re-added: a copied class
 *     keeps its id, so swap requests about it stay. A class the draft dropped
 *     goes, with its swap requests, as a live delete does.
 * Run every method inside a transaction; the controller does.
 */
final class TimetableDrafts
{
    public const STALE = 'The live %s timetable changed after this draft was started (for example an approved swap or an admin\'s change). Discard this draft and start a new one.';

    /** The department's live classes, locked in id order. */
    public static function liveClasses(int $departmentId, bool $lock = false): Collection
    {
        $q = self::live($departmentId)->orderBy('id');

        return ($lock ? $q->lockForUpdate() : $q)->get();
    }

    /** Everything that makes two live timetables different, in one hash. */
    public static function fingerprint(Collection $live): string
    {
        return hash('sha256', $live->map(fn (TimetableEntry $e) => implode('|', [$e->id, ...self::fields($e)]))->implode("\n"));
    }

    /** The department's open draft (draft, pending or rejected), if any. */
    public static function openDraft(int $departmentId, bool $lock = false): ?TimetableDraft
    {
        $q = TimetableDraft::where('department_id', $departmentId)->whereIn('status', TimetableDraft::OPEN)->orderBy('id');

        return ($lock ? $q->lockForUpdate() : $q)->first();
    }

    /** A new draft: a copy of live. 409 while the department has an open one (Q3). */
    public static function start(int $departmentId, User $by): TimetableDraft
    {
        $dept = Department::whereKey($departmentId)->lockForUpdate()->first() ?? abort(404, 'Department not found');   // one at a time
        if ($open = self::openDraft($departmentId)) {
            abort(409, "{$dept->code} already has an open timetable draft (#{$open->id}). Finish or discard it first.");
        }
        $live = self::liveClasses($departmentId, lock: true);
        $draft = TimetableDraft::create(['department_id' => $departmentId, 'status' => 'draft', 'created_by' => $by->id,
            'base_fingerprint' => self::fingerprint($live)]);
        foreach ($live->chunk(200) as $chunk) {
            TimetableDraftEntry::insert($chunk->map(fn (TimetableEntry $e) => [
                'draft_id' => $draft->id, 'source_entry_id' => $e->id, 'source' => 'live',
                ...array_combine(TimetableDraftEntry::CLASS_FIELDS, self::fields($e)),
            ])->values()->all());
        }

        return $draft;
    }

    /** The department's open draft for an upload: started when there is none; 409 while it waits for the HOD. */
    public static function forUpload(int $departmentId, User $by): TimetableDraft
    {
        Department::whereKey($departmentId)->lockForUpdate()->first();
        $draft = self::openDraft($departmentId, lock: true) ?? self::start($departmentId, $by);
        self::mustBeEditable($draft);

        return $draft;
    }

    public static function mustBeEditable(TimetableDraft $draft): void
    {
        if ($draft->status === 'pending') {
            abort(409, "This draft is waiting for the HOD's decision");
        }
        if (! in_array($draft->status, TimetableDraft::EDITABLE, true)) {
            abort(409, "This draft is already {$draft->status}");
        }
    }

    /**
     * What a class of this draft may not clash with: the draft's other classes,
     * other departments' live classes and every scheduled makeup class.
     */
    public static function slotsAround(TimetableDraft $draft, string $term, ?int $exceptDraftEntryId = null): array
    {
        $slots = [];
        foreach ($draft->entries()->where('term', $term)->orderBy('id')->get() as $e) {
            if ($e->id !== $exceptDraftEntryId) {
                $slots[] = ClassChange::slot($e, $e->id, 'draft');
            }
        }
        $outside = TimetableEntry::where('term', $term)
            ->whereNotIn('section_id', Section::select('id')->where('department_id', $draft->department_id))->orderBy('id')->get();
        foreach ($outside as $e) {
            $slots[] = ClassChange::slot($e, $e->id);
        }
        foreach (MakeupClass::where('status', 'scheduled')->orderBy('id')->get() as $m) {
            $slots[] = ClassChange::slot($m, $m->id, 'makeup');
        }

        return $slots;
    }

    /**
     * How the draft differs from live now.
     *
     * @return array{added: list<TimetableDraftEntry>, changed: list<array{TimetableEntry, TimetableDraftEntry}>, removed: list<TimetableEntry>}
     */
    public static function diff(TimetableDraft $draft, Collection $live): array
    {
        $entries = $draft->entries()->orderBy('id')->get();
        $bySource = $entries->whereNotNull('source_entry_id')->keyBy('source_entry_id');
        $out = ['added' => $entries->whereNull('source_entry_id')->values()->all(), 'changed' => [], 'removed' => []];
        foreach ($live as $e) {
            $copy = $bySource[$e->id] ?? null;
            if ($copy === null) {
                $out['removed'][] = $e;
            } elseif (self::fields($copy) !== self::fields($e)) {
                $out['changed'][] = [$e, $copy];
            }
        }

        return $out;
    }

    /** The draft becomes live (R12). The caller has checked the decider and locked the draft. */
    public static function publish(TimetableDraft $draft, User $decider): void
    {
        $dept = Department::find($draft->department_id);
        $live = self::liveClasses($draft->department_id, lock: true);
        if (self::fingerprint($live) !== $draft->base_fingerprint) {
            abort(409, sprintf(self::STALE, $dept->code));
        }

        // Hand-made classes, checked again: what is around them may have changed.
        $conflicts = [];
        foreach ($draft->entries()->where('source', 'edit')->orderBy('id')->get() as $e) {
            $clash = ClassChange::firstClash(ClassChange::slot($e, $e->id, 'draft'), self::slotsAround($draft, $e->term, $e->id));
            if ($clash !== null) {
                $conflicts[] = ['type' => 'clash', 'entry_id' => $e->id, 'detail' => $clash, 'severity' => 'hard'];
            }
        }
        if ($conflicts !== []) {
            throw new ApiException(409, ['message' => 'This timetable clashes with classes outside it', 'conflicts' => $conflicts]);
        }

        $diff = self::diff($draft, $live);
        // [teacher, section] of every class that changes, before and after: read now, live is updated below
        $touched = array_map(fn ($c) => [$c->teacher_id, $c->section_id], [...$diff['removed'], ...$diff['added'], ...array_merge([], ...$diff['changed'])]);
        $removedIds = array_map(fn ($e) => $e->id, $diff['removed']);
        foreach (array_chunk($removedIds, 500) as $ids) {
            SwapRequest::whereIn('entry_id', $ids)->orWhereIn('target_entry_id', $ids)->delete();   // as a live delete
            TimetableEntry::whereIn('id', $ids)->delete();
        }
        // Two steps: two changed classes may trade places, and the unique key
        // (term, section, course, slot) would refuse the first move otherwise.
        foreach ($diff['changed'] as [$e]) {
            $e->update(['term' => '~publishing '.$e->id]);
        }
        foreach ($diff['changed'] as [$e, $copy]) {
            $e->update(array_combine(TimetableDraftEntry::CLASS_FIELDS, self::fields($copy)));
        }
        foreach (array_chunk($diff['added'], 200) as $chunk) {
            TimetableEntry::insert(array_map(fn ($c) => array_combine(TimetableDraftEntry::CLASS_FIELDS, self::fields($c)), $chunk));
        }
        $cleaned = $draft->replaces ? DepartmentCleanup::run($draft->department_id) : [];

        $draft->update(['status' => 'approved', 'decided_by' => $decider->id, 'decided_at' => now('UTC')]);

        // Who is told: the coordinator who sent it; and the teachers and students whose classes changed.
        if ($draft->submitted_by) {
            Notifier::notifyMany([$draft->submitted_by], 'timetable_approved',
                "Your {$dept->code} timetable (draft #{$draft->id}) was approved by {$decider->name} and is now live.", $draft->id);
        }
        Notifier::notifyMany(Notifier::recipientsForEntries(array_column($touched, 0), array_column($touched, 1)),
            'schedule_changed', "The {$dept->code} timetable was updated: your classes changed.");

        Log::info('Timetable draft approved', ['draft_id' => $draft->id, 'department' => $dept->code, 'by' => $decider->id,
            'added' => count($diff['added']), 'changed' => count($diff['changed']), 'removed' => count($diff['removed']), ...$cleaned]);
    }

    /** The department's HOD, or an admin (Q5). */
    public static function mayDecide(User $user, TimetableDraft $draft): bool
    {
        return Roles::of($user) === Roles::ADMIN
            || (Roles::of($user) === Roles::HOD && $user->department_id === $draft->department_id);
    }

    /** A class's fields as they are compared and copied, times as HH:MM:SS. */
    public static function fields(TimetableEntry|TimetableDraftEntry $e): array
    {
        return [(string) $e->term, (int) $e->section_id, (int) $e->course_id, $e->teacher_id !== null ? (int) $e->teacher_id : null,
            $e->room_id !== null ? (int) $e->room_id : null, (string) $e->day_of_week, Fmt::time((string) $e->start_time),
            Fmt::time((string) $e->end_time), (string) ($e->group_label ?? ''), $e->elective_group];
    }

    private static function live(int $departmentId): Builder
    {
        return TimetableEntry::whereIn('section_id', Section::select('id')->where('department_id', $departmentId));
    }
}
