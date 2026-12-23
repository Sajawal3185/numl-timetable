<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Http\Resources\TimetableDraftEntryResource;
use App\Http\Resources\TimetableDraftResource;
use App\Models\Department;
use App\Models\Section;
use App\Models\TimetableDraft;
use App\Models\TimetableDraftEntry;
use App\Models\User;
use App\Services\ClassChange;
use App\Services\Notifier;
use App\Services\TimetableDrafts;
use App\Support\Programs;
use App\Support\Roles;
use Illuminate\Database\UniqueConstraintViolationException;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Http\Response;
use Illuminate\Support\Facades\DB;
use Illuminate\Validation\Rule;

/**
 * Timetable drafts and the HOD's review (web_hod.docx R5, R8-R22; Q2, Q3, Q5).
 *
 *   GET    /api/timetable-drafts                   list (?status=, ?department_id=)   coordinator, HOD, admin
 *   GET    /api/timetable-drafts/{id}              one, with its classes and how it differs from live
 *   POST   /api/timetable-drafts                   start one: a copy of live          coordinator, admin
 *   POST   /api/timetable-drafts/{id}/entries      add a class                        coordinator, admin
 *   PUT    /api/timetable-drafts/{id}/entries/{e}  change one
 *   DELETE /api/timetable-drafts/{id}/entries/{e}  remove one
 *   POST   /api/timetable-drafts/{id}/submit       send to the HOD (who is told)
 *   POST   /api/timetable-drafts/{id}/discard      throw it away (e.g. after a 409 for a stale draft)
 *   POST   /api/timetable-drafts/{id}/approve      it goes live                       HOD, admin
 *   POST   /api/timetable-drafts/{id}/reject       back to the coordinator, with a note
 * Uploads go to the draft too: POST /api/timetable/import (TimetableController).
 * The coordinator and the HOD see only their own department's drafts; an admin any.
 * Teachers and students never (R22). The HOD changes none (R5).
 */
class TimetableDraftController extends Controller
{
    public function index(Request $request): JsonResponse
    {
        $q = $request->validate([
            'status' => ['nullable', Rule::in([...TimetableDraft::STATUSES, 'open'])],
            'department_id' => ['nullable', 'integer'],
        ]);
        $user = $request->user();
        $query = TimetableDraft::with(['department', 'submitter', 'decider'])->withCount('entries')->orderByDesc('id');
        if (Roles::of($user) !== Roles::ADMIN) {
            if (($q['department_id'] ?? null) && (int) $q['department_id'] !== $user->department_id) {
                abort(403, "You can only see your own department's timetable drafts");
            }
            $query->where('department_id', $user->department_id ?? 0);
        } elseif ($q['department_id'] ?? null) {
            $query->where('department_id', $q['department_id']);
        }
        if ($status = $q['status'] ?? null) {
            $status === 'open' ? $query->whereIn('status', TimetableDraft::OPEN) : $query->where('status', $status);
        }

        return response()->json(TimetableDraftResource::collection($query->get())->resolve());
    }

    public function show(Request $request, int $draftId): JsonResponse
    {
        $draft = TimetableDraft::find($draftId) ?? abort(404, 'Timetable draft not found');
        self::mustSee($request->user(), $draft);

        return response()->json(self::full($draft));
    }

    public function store(Request $request): JsonResponse
    {
        $data = $request->validate(['department_id' => ['required', 'integer']]);
        self::mustManage($request->user(), (int) $data['department_id']);
        $draft = DB::transaction(fn () => TimetableDrafts::start((int) $data['department_id'], $request->user()));

        return response()->json(self::full($draft), 201);
    }

    public function addEntry(Request $request, int $draftId): JsonResponse
    {
        $data = $request->validate(ClassChange::rules(required: true));
        $entry = $this->saveEntry($request, $draftId, null, $data);

        return (new TimetableDraftEntryResource($entry))->response()->setStatusCode(201);
    }

    public function updateEntry(Request $request, int $draftId, int $entryId): TimetableDraftEntryResource
    {
        $data = $request->validate(ClassChange::rules(required: false));

        return new TimetableDraftEntryResource($this->saveEntry($request, $draftId, $entryId, $data));
    }

    public function removeEntry(Request $request, int $draftId, int $entryId): Response
    {
        DB::transaction(function () use ($request, $draftId, $entryId) {
            $draft = $this->editable($request, $draftId);
            $entry = $draft->entries()->whereKey($entryId)->first() ?? abort(404, 'Class not found in this draft');
            self::ownProgram($request, (int) $entry->section_id);
            $entry->delete();
            $draft->touch();
        });

        return response()->noContent();
    }

    public function submit(Request $request, int $draftId): JsonResponse
    {
        $draft = DB::transaction(function () use ($request, $draftId) {
            $draft = $this->editable($request, $draftId);
            $user = $request->user();
            $draft->update(['status' => 'pending', 'submitted_by' => $user->id, 'submitted_at' => now('UTC'),
                'decided_by' => null, 'decided_at' => null]);
            // R10: the department's HOD (none: an admin decides it, Q5)
            $hods = User::where('department_id', $draft->department_id)->where('role', Roles::HOD)->pluck('id')->all();
            $code = Department::whereKey($draft->department_id)->value('code');
            Notifier::notifyMany($hods, 'timetable_submitted', "{$user->name} sent the $code timetable for your approval (draft #{$draft->id}).", $draft->id);

            return $draft;
        });

        return response()->json(self::summary($draft));
    }

    public function discard(Request $request, int $draftId): JsonResponse
    {
        $draft = DB::transaction(function () use ($request, $draftId) {
            $draft = self::locked($draftId);
            self::mustManage($request->user(), $draft->department_id);
            if (! in_array($draft->status, TimetableDraft::OPEN, true)) {
                abort(409, "This draft is already {$draft->status}");
            }
            $draft->update(['status' => 'discarded']);

            return $draft;
        });

        return response()->json(self::summary($draft));
    }

    public function approve(Request $request, int $draftId): JsonResponse
    {
        $draft = DB::transaction(function () use ($request, $draftId) {
            $draft = $this->decidable($request, $draftId);
            TimetableDrafts::publish($draft, $request->user());

            return $draft;
        });

        return response()->json(self::summary($draft));
    }

    public function reject(Request $request, int $draftId): JsonResponse
    {
        $data = $request->validate(['note' => ['required', 'string', 'max:1000']]);
        $draft = DB::transaction(function () use ($request, $draftId, $data) {
            $draft = $this->decidable($request, $draftId);
            $user = $request->user();
            $note = trim($data['note']);
            $draft->update(['status' => 'rejected', 'decided_by' => $user->id, 'decided_at' => now('UTC'), 'decision_note' => $note]);
            if ($draft->submitted_by) {   // R16
                $code = Department::whereKey($draft->department_id)->value('code');
                Notifier::notifyMany([$draft->submitted_by], 'timetable_rejected',
                    "{$user->name} rejected your $code timetable (draft #{$draft->id}): $note", $draft->id);
            }

            return $draft;
        });

        return response()->json(self::summary($draft));
    }

    // ------------------------------------------------------------------

    private function saveEntry(Request $request, int $draftId, ?int $entryId, array $data): TimetableDraftEntry
    {
        try {
            return DB::transaction(function () use ($request, $draftId, $entryId, $data) {
                $draft = $this->editable($request, $draftId);
                $entry = $entryId === null ? new TimetableDraftEntry(['draft_id' => $draft->id, 'source_entry_id' => null])
                    : ($draft->entries()->whereKey($entryId)->lockForUpdate()->first() ?? abort(404, 'Class not found in this draft'));

                $fields = [...($entry->exists ? $entry->only(ClassChange::FIELDS) : []), ...$data];
                $sectionDept = Section::whereKey($fields['section_id'])->value('department_id') ?? abort(422, 'Section not found');
                if ($sectionDept !== $draft->department_id) {
                    abort(403, "You can only change your own department's timetable");
                }
                self::ownProgram($request, (int) $fields['section_id']);
                if ($entry->exists) {
                    self::ownProgram($request, (int) $entry->getOriginal('section_id'));
                }
                $entry->fill([...ClassChange::normalize($fields), 'source' => 'edit']);
                $entry->term ??= 'Fall 2026';
                if ($clash = ClassChange::firstClash(ClassChange::slot($entry, $entry->id, 'draft'), TimetableDrafts::slotsAround($draft, $entry->term, $entry->id))) {
                    abort(409, $clash);
                }
                $entry->save();
                $draft->touch();

                return $entry->fresh();
            });
        } catch (UniqueConstraintViolationException) {
            abort(409, 'This section already has this course at that time.');
        }
    }

    /** Locked; the user manages its department; draft or rejected. */
    private function editable(Request $request, int $draftId): TimetableDraft
    {
        $draft = self::locked($draftId);
        self::mustManage($request->user(), $draft->department_id);
        TimetableDrafts::mustBeEditable($draft);

        return $draft;
    }

    /** Locked; the department's HOD or an admin; pending. */
    private function decidable(Request $request, int $draftId): TimetableDraft
    {
        $draft = self::locked($draftId);
        if (! TimetableDrafts::mayDecide($request->user(), $draft)) {
            abort(403, "You can only decide your own department's timetable");
        }
        match ($draft->status) {
            'pending' => null,
            'draft' => abort(409, 'This draft has not been submitted'),
            default => abort(409, "This draft is already {$draft->status}"),
        };

        return $draft;
    }

    private static function locked(int $draftId): TimetableDraft
    {
        return TimetableDraft::whereKey($draftId)->lockForUpdate()->first() ?? abort(404, 'Timetable draft not found');
    }

    private static function mustManage(User $user, int $departmentId): void
    {
        if (! Roles::managesDepartment($user, $departmentId)) {
            abort(403, "You can only change your own department's timetable");
        }
    }

    private static function mustSee(User $user, TimetableDraft $draft): void
    {
        if (Roles::of($user) !== Roles::ADMIN && $user->department_id !== $draft->department_id) {
            abort(403, "You can only see your own department's timetable drafts");
        }
    }

    private static function summary(TimetableDraft $draft): array
    {
        return (new TimetableDraftResource($draft->fresh(['department', 'submitter', 'decider'])))->resolve();
    }

    /** The draft, its classes, and how many it adds, changes and removes against live now. */
    private static function full(TimetableDraft $draft): array
    {
        $diff = TimetableDrafts::diff($draft, TimetableDrafts::liveClasses($draft->department_id));

        return [
            ...self::summary($draft),
            'changes' => ['added' => count($diff['added']), 'changed' => count($diff['changed']), 'removed' => count($diff['removed'])],
            'entries' => TimetableDraftEntryResource::collection($draft->entries()->orderBy('day_of_week')->orderBy('start_time')->orderBy('id')->get())->resolve(),
        ];
    }

    /** A coordinator changes their own program's classes only (#19: SE's coordinator BSSE). */
    private static function ownProgram(Request $request, int $sectionId): void
    {
        $program = Programs::forCoordinator($request->user());
        if ($program && Programs::of(Section::whereKey($sectionId)->value('name')) !== $program) {
            abort(403, "You can only change the {$program} timetable");
        }
    }
}
