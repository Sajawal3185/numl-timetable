<?php

namespace App\Http\Controllers\Api;

use App\Exceptions\UnreadableFile;
use App\Http\Controllers\Controller;
use App\Models\Department;
use App\Services\DepartmentImport;
use App\Services\UploadCategoryDetector;
use App\Services\TimetableImport\SheetReader;
use App\Support\DryRun;
use App\Support\Roles;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Log;
use Throwable;

/**
 * A department's lists from a file (new in PHP, decided 3 Dec):
 *
 *   POST /api/departments/{id}/import/{kind}   kind: teachers, courses, sections or rooms
 *
 * Multipart form: file (.xlsx, .xls, .csv or .pdf, at most 10 MB) and dry_run
 * (default true: only a report, nothing saved). The department's HOD or
 * coordinator, or an admin. What each kind reads: DepartmentImport.
 */
class DepartmentDataController extends Controller
{
    private const MAX_MB = 10;

    public function import(Request $request, int $departmentId, string $kind): JsonResponse
    {
        $request->validate([
            'dry_run' => ['sometimes', 'nullable'],
            'file' => ['required', 'file'],
        ]);
        $dryRun = DryRun::from($request);   // missing or blank: true

        $department = Department::find($departmentId) ?? abort(404, 'Department not found');
        if (! Roles::managesDepartment($request->user(), $department->id)) {
            abort(403, "You can only manage your own department's data");
        }

        $file = $request->file('file');
        $originalName = $file->getClientOriginalName();
        if (! in_array(strtolower(pathinfo($originalName, PATHINFO_EXTENSION)), SheetReader::EXTENSIONS, true)) {
            abort(400, 'Upload an .xlsx, .xls, .csv or .pdf file');
        }
        if ($file->getSize() > self::MAX_MB * 1024 * 1024) {
            abort(413, 'File too large (max '.self::MAX_MB.' MB)');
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

        $detected = UploadCategoryDetector::detect($sheets);
        if ($detected !== null && $detected !== $kind) {
            abort(422, "This file appears to contain a $detected list, but you selected $kind. Choose the matching file category.");
        }

        return response()->json(DepartmentImport::run($kind, $department, $sheets, $request->user(), $dryRun));
    }
}
