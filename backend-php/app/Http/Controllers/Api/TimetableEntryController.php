<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Http\Resources\TimetableEntryResource;
use App\Models\Section;
use App\Models\SwapRequest;
use App\Models\TimetableEntry;
use App\Services\ClassChange;
use App\Services\MakeupSolver;
use App\Services\Notifier;
use App\Support\Programs;
use App\Support\Roles;
use Illuminate\Database\UniqueConstraintViolationException;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Http\Response;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;

/**
 * One class of the weekly timetable, changed by hand (new in PHP): the
 * Department Timetable page, where a coordinator sees a section's week and puts
 * a class right without uploading the whole file again.
 *
 *   POST   /api/timetable            add a class
 *   PUT    /api/timetable/{id}       change any of its fields
 *   DELETE /api/timetable/{id}       remove it (and the swap requests about it)
 *
 * An admin only (any department). A coordinator's change goes to the
 * department's draft, which the HOD approves (R8, Q2: TimetableDraftController);
 * never the HOD (R2-R4, web_hod.docx). Every save
 * is checked like a makeup booking (SchedulerRules::hardClashes against every
 * class and scheduled makeup): a teacher, room or section in two places at once
 * is refused with 409. The class's teacher and the section's students are told
 * (schedule_changed), in the same transaction as the change. There is one
 * database, so the Archive's My Timetable and the Timetable show it at once.
 */
class TimetableEntryController extends Controller
{
    public const DRAFT_ONLY = "A coordinator's changes go to the department's draft, which the HOD approves";

    public function store(Request $request): JsonResponse
    {
        self::liveIsAnAdmins($request);
        $data = $request->validate(ClassChange::rules(required: true));
        $entry = $this->save($request, new TimetableEntry, $data);

        return (new TimetableEntryResource($entry))->response()->setStatusCode(201);
    }

    public function update(Request $request, int $entryId): TimetableEntryResource
    {
        self::liveIsAnAdmins($request);
        $data = $request->validate(ClassChange::rules(required: false));
        $entry = TimetableEntry::find($entryId) ?? abort(404, 'Class not found');

        return new TimetableEntryResource($this->save($request, $entry, $data));
    }

    public function destroy(Request $request, int $entryId): Response
    {
        self::liveIsAnAdmins($request);
        DB::transaction(function () use ($request, $entryId) {
            $entry = TimetableEntry::whereKey($entryId)->lockForUpdate()->first() ?? abort(404, 'Class not found');
            $this->authorizeSection($request, $entry->section_id);
            $what = ClassChange::describe($entry);

            // Swap requests point at the class (no cascade): they go with it.
            $swaps = SwapRequest::where('entry_id', $entry->id)->orWhere('target_entry_id', $entry->id)->delete();
            $entry->delete();

            Notifier::notifyMany(Notifier::recipientsForEntries([$entry->teacher_id], [$entry->section_id]),
                'schedule_changed', "Class removed from the timetable: $what.");
            Log::info('Timetable class removed', ['entry_id' => $entryId, 'swaps_removed' => $swaps, 'by' => $request->user()->id]);
        });

        return response()->noContent();
    }

    private function save(Request $request, TimetableEntry $entry, array $data): TimetableEntry
    {
        try {
            return DB::transaction(function () use ($request, $entry, $data) {
                $isNew = ! $entry->exists;
                if (! $isNew) {
                    $entry = TimetableEntry::whereKey($entry->id)->lockForUpdate()->first() ?? abort(404, 'Class not found');
                    $this->authorizeSection($request, $entry->section_id);   // the department it is in now
                }
                $before = $isNew ? null : $entry->replicate();
                $wasWhat = $isNew ? null : ClassChange::describe($entry);

                $fields = [...($isNew ? [] : $entry->only(ClassChange::FIELDS)), ...$data];
                Section::whereKey($fields['section_id'])->exists() || abort(422, 'Section not found');
                $this->authorizeSection($request, (int) $fields['section_id']);   // and the one it goes to
                $entry->fill(ClassChange::normalize($fields));

                $candidate = ClassChange::slot($entry, $isNew ? null : $entry->id);
                if ($clash = ClassChange::firstClash($candidate, app(MakeupSolver::class)->activeSlots($entry->term ?? 'Fall 2026'))) {
                    abort(409, $clash);
                }
                $entry->save();

                $teachers = [$entry->teacher_id, $before?->teacher_id];
                $sections = [$entry->section_id, $before?->section_id];
                $now = ClassChange::describe($entry);
                Notifier::notifyMany(Notifier::recipientsForEntries($teachers, $sections), 'schedule_changed',
                    $isNew ? "Class added to the timetable: $now." : "Timetable changed: $now (was $wasWhat).", $entry->id);
                Log::info($isNew ? 'Timetable class added' : 'Timetable class changed', ['entry_id' => $entry->id, 'by' => $request->user()->id]);

                return $entry;
            });
        } catch (UniqueConstraintViolationException) {
            abort(409, 'This section already has this course at that time.');
        }
    }

    private function authorizeSection(Request $request, int $sectionId): void
    {
        $departmentId = Section::whereKey($sectionId)->value('department_id');
        if (! Roles::managesDepartment($request->user(), $departmentId)) {
            abort(403, "You can only change your own department's timetable");
        }
        // a coordinator adds classes to their own program only (point 12)
        $program = Programs::forCoordinator($request->user());
        if ($program && Programs::of(Section::whereKey($sectionId)->value('name')) !== $program) {
            abort(403, "You can only change the {$program} timetable");
        }
    }

    /** R8, Q2/Q5: live is changed by hand by an admin only; a coordinator's change goes to a draft. */
    private static function liveIsAnAdmins(Request $request): void
    {
        if (Roles::of($request->user()) !== Roles::ADMIN) {
            abort(403, self::DRAFT_ONLY);
        }
    }
}
