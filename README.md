# NUML Timetable

The Timetable Automation system on its own: each person's weekly timetable,
class swaps with department approval, makeup classes, empty rooms, department
setup (timetable upload, staff, rooms, sections, events) and notifications.

This repository was split from `timetable-automation` on 14 Dec 2026, so the team
can work on the Timetable without touching the original. The original keeps the
NUML Archive (past papers, lecture materials, GPA calculator, software list) and
its own deployment. **The two repositories never share a database.**

## Where it came from

The starting point is `timetable-automation`'s `main` plus the work that was
still in open pull requests there, merged here before review:

| Merged | What |
|---|---|
| #133 → #175 (the frontend chain, through `fe-replace-cleanup`) | staff login and signup, My Department, Department Timetable, Empty Rooms, makeup by shift, swap clash checks, Replace on upload, ... |
| #174 | Replace upload: the department keeps only what the new timetable uses |
| #173 | refuse same-time swaps, weekend makeups and Sunday classes |
| #171 | names need two letters; admins and coordinators can correct one |
| #161 | `demo:remove` |

Not brought over: #157 (staging preview, "do not merge"), #101 (GPA, Archive).
Because these PRs were merged without their reviews, **treat the starting code
as unreviewed**: test what you touch. The open PRs stay open in the original
repository; their code is here, their review comments are not.

Then the Archive was removed: its API (exam papers, lecture materials, GPA,
software), pages, tests and tables (migration `2026_12_14_000001_drop_archive_tables`),
and the old Python backend (`backend/`, replaced by `backend-php/`).

## What is where

| Folder | What |
|---|---|
| `backend-php/` | the API (Laravel). Start with its [README](backend-php/README.md) and [CONVENTIONS](backend-php/CONVENTIONS.md) |
| `frontend/html/timetable/` | the staff app: teachers, HODs, coordinators, admins |
| `frontend/html/*.html` | the student side: login, signup, forgot password, **My Timetable**; and the admins' Students page |
| `frontend-tests/` | browser tests (jsdom) against a local backend |
| `docs/api-contract.md` | every endpoint; the single source of truth |

Students still log in on the student pages (`html/login.html`) and see their
section's week on `html/my-timetable.html`. A student who logs in on the staff
page is handed there with the same login.

## Deploying it (a second, separate deployment)

Follow [backend-php/DEPLOY.md](backend-php/DEPLOY.md), with these differences:

1. **A new database.** In the same Aiven MySQL service, create a new database
   (for example `numl_timetable`) and use it in `DB_URL`. Never reuse the original
   service's database: both apps would migrate the same tables. (If you do by
   mistake, the Archive-table migration stops with "This database still has
   Archive data" before changing anything.)
2. **A new Render web service** from this repository: Docker, root directory
   `backend-php`, health check `/api/health`. New `APP_KEY` and a new
   `JWT_SECRET_KEY`, never the original's.
3. **No upload storage.** Skip the "Uploads: Supabase Storage" section and
   `UPLOAD_DISK`: nothing here stores files. Skip `software:defaults` too.
4. **A new Netlify site** from this repository (publish directory `frontend`).
   Then set `API_BASE` to the new Render URL in **both**
   `frontend/js/timetable/tt-config.js` and `frontend/js/api.js` (today they
   point at the original service), and put the new Netlify address in the Render
   service's `CORS_ORIGINS`.
5. **Data:** the database starts empty. Run `php artisan demo:seed` against it
   from a laptop (DEPLOY.md, "Demo data"), or upload a real timetable.

To save free hours, the original Render service can be **suspended** (Settings
→ Suspend) once this one works; Resume brings it back unchanged.

## Known follow-ups

- The student pages' notification bell has no browser test any more (its old
  test was built on Archive uploads).
- `docs/postman/` still holds Archive requests; they now answer 404.
- `css/app.css` still has the Archive pages' styles (harmless, unused).
