<?php

namespace App\Http\Controllers\Api;

use App\Exceptions\UnreadableFile;
use App\Http\Controllers\Controller;
use App\Http\Resources\TimetableEntryResource;
use App\Models\Department;
use App\Models\Section;
use App\Models\SwapRequest;
use App\Models\TimetableEntry;
use App\Services\TimetableDrafts;
use App\Services\TimetableImport\DepartmentCleanup;
use App\Services\TimetableImport\ImportIssue;
use App\Services\TimetableImport\SheetReader;
use App\Services\TimetableImport\TimetableLoader;
use App\Services\TimetableImport\TimetableParser;
use App\Services\TimetableImport\TimetableRow;
use App\Services\UploadCategory;
use App\Support\DayTime;
use App\Support\DryRun;
use App\Support\OwnSection;
use App\Support\Programs;
use App\Support\Roles;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Http\Resources\Json\AnonymousResourceCollection;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Symfony\Component\HttpKernel\Exception\HttpExceptionInterface;
use Throwable;

/**
 * The timetable (backend/app/routers/timetable.py):
 *   GET  /api/timetable         list entries; the personal timetable calls it with teacher_id or section_id
 *   POST /api/timetable/import  upload a department timetable. Python reads .xlsx and .csv;
 *                               PHP also reads .xls and .pdf (see PdfTableReader).
 *                               replace=true: the department's current classes go first, and
 *                               afterwards what the new file doesn't use (DepartmentCleanup).
 * One class by hand: TimetableEntryController.
 *
 * A coordinator's upload (dry_run=false) goes to the department's draft, which
 * the HOD approves (web_hod.docx R8, Q2): live is not touched, and replace
 * empties the draft instead (the clean-up runs when it is approved). An
 * admin's goes live as before (Q5).
 */
class TimetableController extends Controller
{
    private const MAX_IMPORT_MB = 10;

    private const PREVIEW_ROWS = 25;

    /** What a replace removes besides classes (DepartmentCleanup::run), before it has run. */
    private const NOTHING_CLEANED = ['sections_removed' => 0, 'students_unassigned' => 0, 'makeups_removed' => 0,
        'courses_removed' => 0, 'teachers_removed' => 0, 'rooms_removed' => 0];

    public function index(Request $request): AnonymousResourceCollection
    {
        $q = $request->validate([
            'section_id' => ['nullable', 'integer'],
            'teacher_id' => ['nullable', 'integer'],
            'room_id' => ['nullable', 'integer'],
            'course_id' => ['nullable', 'integer'],
            'department_id' => ['nullable', 'integer'],
            'day' => ['nullable', 'string'],
            'skip' => ['sometimes', 'integer', 'min:0'],
            'limit' => ['sometimes', 'integer', 'min:1', 'max:2000'],
        ]);

        $query = TimetableEntry::query();

        // A coordinator browses only their own department's timetable
        // (Wajiha's coordinator changes, point 11), even when department_id is
        // left out, so a direct API request cannot list another department's week.
        // A teacher's classes (?teacher_id=) are not cut down: a HOD who teaches in
        // another department still sees that class in My Timetable, and the makeup
        // and swap pages still see every class of the teacher (Sajawal's review).
        // department_id=0 means "no filter", as everywhere else here.
        // (A HOD is not limited: Amna's HOD doc, R7/Q10, lets them pick any department and view it.)
        if (Roles::of($request->user()) === Roles::COORDINATOR && ! ($q['teacher_id'] ?? null)) {
            $ownDepartmentId = $request->user()->department_id;
            if ($ownDepartmentId === null) {
                abort(403, 'Your account is not assigned to a department');
            }
            if (($q['department_id'] ?? null) && (int) $q['department_id'] !== (int) $ownDepartmentId) {
                abort(403, "You can only view your own department's timetable");
            }
            $q['department_id'] = (int) $ownDepartmentId;
            // and a coordinator only their own program (point 12): SE's coordinator BSSE
            if ($program = Programs::forCoordinator($request->user())) {
                $query->whereIn('section_id', Programs::sectionIds((int) $ownDepartmentId, $program));
            }
        }

        OwnSection::limit($query, $request->user(), $q['section_id'] ?? null);
        foreach (['section_id', 'teacher_id', 'room_id', 'course_id'] as $column) {
            if ($q[$column] ?? null) {   // 0 means "no filter", as in Python
                $query->where($column, $q[$column]);
            }
        }
        if ($q['department_id'] ?? null) {
            $query->whereIn('section_id', Section::select('id')->where('department_id', $q['department_id']));
        }
        if ($q['day'] ?? null) {
            $day = DayTime::normalizeDay($q['day']) ?? abort(422, 'Unrecognised day: '.DayTime::repr($q['day']));
            $query->where('day_of_week', $day);
        }

        // Day NAME order (Friday, Monday, ...), exactly like Python; the frontend sorts by weekday itself.
        $entries = $query->orderBy('day_of_week')->orderBy('start_time')
            ->skip((int) ($q['skip'] ?? 0))->take((int) ($q['limit'] ?? 500))
            ->get();

        return TimetableEntryResource::collection($entries);
    }

    /**
     * Upload a department timetable (.xlsx, .xls, .csv or .pdf). An admin for any
     * department; a coordinator for their own only. Never the HOD (R1).
     * dry_run=true (the default) only previews: nothing is saved. With
     * dry_run=false the classes are split into sections, courses, teachers and
     * rooms and saved in one transaction (all or nothing).
     */
    public function import(Request $request): JsonResponse
    {
        $request->validate([
            'department_code' => ['required', 'string'],
            'dry_run' => ['sometimes', 'nullable'],
            'replace' => ['sometimes', 'nullable', 'in:true,false,1,0,on,off,yes,no,'],
            'file' => ['required', 'file'],
        ]);
        $dryRun = DryRun::from($request);   // missing or blank: true
        // A new version of the department's timetable: its current classes go first,
        // in the same transaction, so a class that moved isn't left in its old slot.
        $replace = in_array(strtolower((string) $request->input('replace', '')), ['true', '1', 'on', 'yes'], true);

        $file = $request->file('file');
        $originalName = $file->getClientOriginalName();
        if (! in_array(strtolower(pathinfo($originalName, PATHINFO_EXTENSION)), SheetReader::EXTENSIONS, true)) {
            abort(400, 'Upload an .xlsx, .xls, .csv or .pdf file');
        }
        $code = strtoupper(trim($request->input('department_code')));
        if (! in_array($code, TimetableParser::DEPARTMENTS, true)) {
            abort(422, 'department_code must be one of '.json_encode(TimetableParser::DEPARTMENTS));
        }
        $departmentId = Department::whereRaw('LOWER(code) = ?', [strtolower($code)])->orderBy('id')->value('id');
        if (! Roles::managesDepartment($request->user(), $departmentId)) {
            abort(403, "You can only upload your own department's timetable");
        }
        $toDraft = Roles::of($request->user()) !== Roles::ADMIN;   // R8, Q2: a coordinator's
        $draft = $toDraft ? TimetableDrafts::openDraft((int) $departmentId) : null;
        if (! $dryRun && $draft?->status === 'pending') {
            abort(409, "This draft is waiting for the HOD's decision");
        }
        if ($file->getSize() > self::MAX_IMPORT_MB * 1024 * 1024) {
            abort(413, 'File too large (max '.self::MAX_IMPORT_MB.' MB)');
        }
        if ($file->getSize() === 0) {
            abort(400, 'Uploaded file is empty');
        }

        try {
            $sheets = SheetReader::read($file->getRealPath(), $originalName);
        } catch (UnreadableFile $e) {   // our own reader's message, written for the uploader
            abort(400, $e->getMessage());
        } catch (Throwable $e) {   // a corrupt workbook, an encrypted PDF, ...
            // The library's own message can hold server paths: it goes to the log only.
            Log::warning('Import: file not readable', ['file' => $originalName, 'error' => $e->getMessage()]);
            abort(400, SheetReader::UNREADABLE);
        }

        $parsed = TimetableParser::parse($sheets, $code);
        // A teachers, courses, sections or rooms list is not a timetable, whatever the request says.
        UploadCategory::assertMatches('timetable', $sheets, $code, $parsed->rows !== []);
        [$good, $validationIssues] = TimetableParser::validate($parsed->rows);
        $issues = [...$parsed->issues, ...$validationIssues];

        $report = [
            'dry_run' => $dryRun,
            'sheets_read' => $parsed->sheetsRead,
            'sheets_skipped' => $parsed->sheetsSkipped,
            'rows_parsed' => count($parsed->rows),
            'rows_valid' => count($good),
            'issues' => array_map(fn (ImportIssue $i) => $i->toArray(), $issues),
            'preview' => array_map(fn (TimetableRow $r) => [
                'section' => $r->section, 'day' => $r->day,
                'start_time' => substr($r->startTime, 0, 5), 'end_time' => substr($r->endTime, 0, 5),
                'course_code' => $r->courseCode, 'course_title' => $r->courseTitle,
                'teacher' => $r->teacher, 'room' => $r->room,
            ], array_slice($good, 0, self::PREVIEW_ROWS)),
            'entries_created' => 0,
            'entries_skipped_existing' => 0,
            'sections_created' => 0,
            'courses_created' => 0,
            'teachers_created' => 0,
            'rooms_created' => [],
            'replace' => $replace,
            // with replace: the department's classes (and swap requests on them) that go first
            'entries_to_remove' => ! $replace ? 0 : ($draft ? $draft->entries()->count() : self::departmentEntries($departmentId)->count()),
            'entries_removed' => 0,
            'swaps_removed' => 0,
            // with replace: the department's sections the file doesn't name, and their students
            // (a file with nothing valid saves nothing and removes nothing)
            ...($replace && $good !== [] ? DepartmentCleanup::preview($departmentId, array_map(fn (TimetableRow $r) => $r->section, $good))
                : ['sections_to_remove' => [], 'students_to_reassign' => 0]),
            ...self::NOTHING_CLEANED,
        ];
        // Nothing valid: nothing is saved, and with replace nothing is removed either.
        if ($dryRun || $good === []) {
            return response()->json($report);
        }

        $removed = ['entries_removed' => 0, 'swaps_removed' => 0, ...self::NOTHING_CLEANED];
        if ($toDraft) {
            return response()->json(self::intoDraft($report, $removed, $good, $code, $replace, (int) $departmentId, $request));
        }
        try {
            $summary = DB::transaction(function () use ($good, $code, $replace, $departmentId, &$removed) {
                if ($replace) {
                    $ids = self::departmentEntries($departmentId)->pluck('id')->all();
                    foreach (array_chunk($ids, 500) as $chunk) {
                        $removed['swaps_removed'] += SwapRequest::whereIn('entry_id', $chunk)->orWhereIn('target_entry_id', $chunk)->delete();
                        $removed['entries_removed'] += TimetableEntry::whereIn('id', $chunk)->delete();
                    }
                }

                $summary = TimetableLoader::load($good, $code);
                if ($replace && $departmentId !== null) {   // a new department has nothing old
                    $removed = [...$removed, ...DepartmentCleanup::run((int) $departmentId)];
                }

                return $summary;
            });
        } catch (Throwable $e) {
            report($e);
            abort(500, 'Import failed and was rolled back: '.$e->getMessage());
        }
        if ($replace) {
            Log::info('Timetable replaced', ['department' => $code, ...$removed, 'by' => $request->user()->id]);
        }

        return response()->json([
            ...$report,
            ...$removed,
            'entries_created' => $summary->entriesCreated,
            'entries_skipped_existing' => $summary->entriesSkippedExisting,
            'sections_created' => $summary->sectionsCreated,
            'courses_created' => $summary->coursesCreated,
            'teachers_created' => $summary->teachersCreated,
            'rooms_created' => $summary->roomsCreated,
        ]);
    }

    /** A coordinator's upload, saved to the department's open draft (started if there is none). */
    private static function intoDraft(array $report, array $removed, array $good, string $code, bool $replace, int $departmentId, Request $request): array
    {
        try {
            [$summary, $draft] = DB::transaction(function () use ($good, $code, $replace, $departmentId, $request, &$removed) {
                $draft = TimetableDrafts::forUpload($departmentId, $request->user());
                if ($replace) {   // the draft keeps only the file's classes; the clean-up waits for the approval
                    $removed['entries_removed'] = $draft->entries()->delete();
                    $draft->replaces = true;
                }
                $summary = TimetableLoader::load($good, $code, $draft);
                $draft->touch();
                $draft->save();

                return [$summary, $draft];
            });
        } catch (HttpExceptionInterface $e) {
            throw $e;   // 409: waiting for the HOD
        } catch (Throwable $e) {
            report($e);
            abort(500, 'Import failed and was rolled back: '.$e->getMessage());
        }
        Log::info('Timetable upload saved to a draft', ['department' => $code, 'draft_id' => $draft->id, 'replace' => $replace, 'by' => $request->user()->id]);

        return [
            ...$report,
            ...$removed,
            'draft_id' => $draft->id,
            'entries_created' => $summary->entriesCreated,
            'entries_skipped_existing' => $summary->entriesSkippedExisting,
            'sections_created' => $summary->sectionsCreated,
            'courses_created' => $summary->coursesCreated,
            'teachers_created' => $summary->teachersCreated,
            'rooms_created' => $summary->roomsCreated,
        ];
    }

    /** The classes of every section of the department (none when it doesn't exist yet). */
    private static function departmentEntries(int|string|null $departmentId): Builder
    {
        return TimetableEntry::whereIn('section_id', Section::select('id')->where('department_id', (int) ($departmentId ?? 0)));
    }
}
