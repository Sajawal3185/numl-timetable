# PR 5: Secure backend upload validation

Branch: `fix/upload-backend-validation` (from `main`)

## What changed
The server now decides whether a file matches the selected category, so skipping the page's checks does not get a wrong file saved.

- New `app/Services/UploadCategory.php`. A file that clearly belongs to another category (teachers, courses, sections, rooms, timetable) is refused with **422** and a message such as: "This file looks like a teachers list, not a courses list. A courses list needs "code" and "title" columns. Choose the matching category, or upload the right file."
- Applies to checks (`dry_run=true`) and saves (`dry_run=false`).
- Wired into `DepartmentDataController::import` and `TimetableController::import`.
- `DepartmentImport::headerScore()` (small refactor of the header search, behaviour unchanged) scores how well a file fits a list category. A name-and-email file is a teachers list even though a sections list would also accept a "name" column.
- A file that fits no category at all keeps today's behaviour (200 with the "No header row found" report).
- A name-only file fits several lists, so it is not refused.
- A timetable header with no valid rows is still a timetable (reported, not refused).

Tests: `tests/Feature/UploadCategoryTest.php` (8 tests). Full backend suite: 519 tests pass (16 skipped, as before).

## Note for review
Steps 1 to 3 (selected-category-only reporting, file category detection, structure validation) are not in this PR, so the frontend still shows the 422 message through its normal error display.
