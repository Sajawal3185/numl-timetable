# PR 4: Prevent saving an outdated or invalid preview

Branch: `fix/upload-preview-revalidation` (from `main`)

## What changed
Department page, Uploads tab (`frontend/js/timetable/tt-department.js`):

- Changing the category dropdown, the file, or the Replace option clears the previous preview and closes Save immediately. The page says why and asks for **Check file** again.
- Each successful check remembers what it was for: category, department, Replace, and the file (same object, name, size, last-modified time). Save sends only exactly that. If anything differs, Save does not upload; it asks for a new check.
- A new check starts from nothing: the old report and Save are gone before the answer arrives. A failed check leaves nothing to save.
- After a successful save, another save needs a new check.

Tests: `frontend-tests/department.mjs` asserts the messages and that Save does nothing for an unchecked choice.

## How to test by hand
1. Check a good Sections file: Save opens. Change the dropdown: Save closes, report clears, message asks to check again.
2. Check again, then pick another file: same.
3. Check, then tick/untick Replace (Timetable): same.
4. Admin: switch department after a check: Save closes and the report clears.

## Not in this PR
Detecting a wrong-category file (PR 2/3) and the backend checks (PR 5).
