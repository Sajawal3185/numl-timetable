# Frontend browser tests

These scripts open the real pages from `frontend/` in jsdom, a browser that runs
in Node, and click through them against a local PHP backend. They live outside
`frontend/`, so Netlify never publishes them. (The harness, `lib.mjs`, comes
from #86.)

| Script | What it covers |
|---|---|
| `archive-auth.mjs` | The Archive's student login (NUML email only: a roll number or ID is refused in the page; teachers, HODs, coordinators and admins turned away, token thrown away), the admin login (students and HODs turned away; no signup link, a forgot link for admins), which login page a logged-out visitor gets, student-only signup (in the page; the server refuses other domains), a taken roll number, wrong code, 5 wrong codes closing the form, forgot password, HOD 403 on the review queue, mock-mode notice |
| `my-timetable.mjs` | My Timetable: a student's section week with the Archive login only (names resolved, days in order, today marked, the Today box), another section's student, teachers and admins pointed to the Timetable app, the dashboard links, mock mode. Makeup checks with `WITH_MAKEUPS=1`: this week's in the grid, last week's left out, a later one under Upcoming makeups. A stubbed makeup list checks that one earlier this week stays in the grid, the week before is left out, and Saturday/Sunday show only when they have a class or are today. The role from `/api/auth/me` wins over the saved one. "Your section": a student moves to another department's section and sees its week, a refused change shows the reason, a student with no section is asked to choose one. Also: a student gets 403 on every timetable/makeup/swap write and on another section's timetable and makeups, and `/api/teachers` gives them only id, name, department |
| `timetable-auth.mjs` | The Timetable is staff-only: its login (forgot and teacher signup links, students pointed to the Archive), teacher signup end to end (student and other emails refused in the page, NUML email makes an unlinked teacher, a taken email, missing department, short and too-long (bytes) passwords, resend after the minute, 5 wrong codes locking it, and closed signup: forms and the login link hidden, domains from `signup-options`, an older server's 400 shown as closed, with stubbed answers), a coordinator's nav and approvals (their own department's swap shown and approved from the page; another department's coordinator sees none and gets 403 on approve and reject), staff log in on the Timetable only, a student (or an old student session on any Timetable page) is handed to the Archive's My Timetable with the exact same token, `tt-api.js` answers (an empty or non-JSON 2xx is an error, 204 is not; Laravel and FastAPI error shapes; timeout; no network; no Authorization on public calls), the teacher's week still works, staff forgot password end to end (an admin), a staff ID with no email gets the same answer and no code, lock vs per-address limit, mock mode (and its coordinator account). Section 5 waits a minute for the resend |
| `department.mjs` | My Department: a coordinator's staff (linking a teacher record, one HOD at a time), a sections list and a timetable checked then saved, a room added and edited (shared rooms read-only), an event added and deleted; a HOD without the Staff tab; an admin's department picker; a check that answers after the file, kind or department changed opens nothing; an admin editing a shared room, giving it to a department and making it shared again, and adding, editing and deleting a university-wide event; a coordinator handing over and then refused as a teacher. Needs the backend PRs #136, #137 and #138 (and the same fresh database: run each script on its own fresh copy) |
| `dept-timetable.mjs` | Replace on upload: the check says how many classes go (and removes nothing), changing Replace closes Save, Save asks first (No keeps everything), then SE's 12 seeded classes are replaced by the file's 3 and CS's are untouched. The Department Timetable page: program, semester and shift read from the section names, each filter narrowing the next; a section's week with names; add a class (end before start refused in the page, a clash naming the class in the way, the teacher notified), change one (moved to another day and room), remove one (asks first); a class added for BSSE-5A shows in the student's My Timetable; a teacher refused, a HOD allowed, an admin's department picker (`?department=`); mock mode. Needs the timetable edit PR |
| `section-counts.mjs` | Student counts: a timetable upload makes a section with none; the makeup search shows the server's sentence (no "Please check the form", no "None"); the Sections tab (`#sections`) lists SE's sections, marks and counts the missing one, refuses 0, saves two at once with Save all and one with Enter; the search then finds slots, only inside the section's shift hours (one period is the default), and an empty result (3 hours) says why; a HOD has the tab, a teacher's PUT gets 403. Needs the section count PR |
| `archive-alerts.mjs` | The Archive's bell: an admin told an upload waits (on the admin dashboard, with a link to the review page), a student told it was approved (a link to Past Papers), about a makeup class and a swap request for their section (links to My Timetable), mark one read, mark all read, Escape and a click elsewhere close it (focus back on the bell), one error line for repeated failures, no request while the tab is hidden, one poll after 15 s (it waits 16 s), a failed check shown on the bell, logout stopping it, the bell in the nav bar of the other pages (lecture and review pages too), none in mock mode |
| `admin-students.mjs` | The admins' Students page: every student listed, the department filter, a password set for a no-email roster account (and the student logs in with it), a roll number corrected, found by search, refused for a second account, then freed; a student moved to another section and back; linked from the admin dashboard; students kept off. Needs #143 |
| `empty-rooms.mjs` | Empty Rooms: opens on today's next hour; a room busy in the timetable (and free just before, which needs 24-hour times); no room big enough; end before start; a room taken by a booked makeup class; the department's rooms vs all rooms. Needs #137 and #146 |
| `software.mjs` | Software and Tools from the API: the 60 starting tools, pages, search, a card's courses / systems / steps, the course filter; an admin adds a tool (a non-web or malformed link refused in the page, the input tidied), edits and deletes it; students get no form, and their direct POST, PUT and DELETE get 403; a failed load and a failed save show the reason; 305 tools load in two requests (300 a request); mock mode reads `mock/software-resources.json`. Needs #144 |
| `gpa.mjs` | GPA: a semester saved to the record (missing code and badly written semester refused), its GPA on NUML's scale (A + B+ = 3.75), saving it again, a second semester and the CGPA (3.17), the CGPA tab filled from the record, a course deleted; a request failing mid-save (the other courses still saved, the failed one named, Save again adds only it; a 403 stops and lists what was not tried); another student can neither see nor delete the record (404), staff get 403, and 409 means only an already-saved course; mock mode keeps the calculator only. Needs #145 |
| `archive-uploads.mjs` | Past papers and lectures: a student uploads a paper (a .doc refused in the page, My uploads says it waits), an admin approves it and corrects the instructor, another student finds and downloads it; a student's lecture (instructor required) rejected with a reason the student then sees; an admin's own lecture public at once; a student kept off the review page; a teacher's upload refused (403). Ported from #86. Needs #131 and #140 |

## Run them

Use a **fresh** scratch database for **each script**, and again before running one a second time (a second run fails on the accounts the first one made): the scripts expect the demo seed,
one admin with a personal email, and nothing else. Never point this at staging.
Inside a script the numbered sections run in order and build on each other (in
`archive-auth.mjs`, section 6 uses the account section 4 made, and 6b changes the
admin password that section 7 logs in with), so run a script whole, never one section.

1. Start the backend in Git Bash, from `backend-php/`:

   ```bash
   export DB_URL= DB_SSL_CA= DB_CONNECTION=sqlite DB_DATABASE=/tmp/fe-test.sqlite \
          UPLOAD_DISK=local EMAIL_PROVIDER=console LOG_CHANNEL=single SEED_PASSWORD=frontend-test-1
   rm -f /tmp/fe-test.sqlite && touch /tmp/fe-test.sqlite
   : > storage/logs/laravel.log   # empty the log: the scripts read codes from it
   php artisan migrate --seed --force
   php artisan admin:create test.admin@gmail.com "Test Admin"   # password: frontend-test-1
   php artisan serve --port=8124
   ```

   **On Windows**, `artisan serve` starts its PHP server without the `TEMP`
   variable, so uploads fail ("unable to create a temporary file"). Start PHP's
   server directly instead, which keeps `TEMP`:

   ```bash
   cd public && php -S 127.0.0.1:8124 ../vendor/laravel/framework/src/Illuminate/Foundation/resources/server.php
   ```

   Run it from the same shell, so the variables exported above reach it
   (`artisan serve` drops most of them too).

   For the makeup checks in `my-timetable.mjs`, add three makeup classes for
   section 1 (today, a week ago, and in three weeks), then run it with
   `WITH_MAKEUPS=1`. **Run this before `php artisan serve`** (or stop the
   server, run it, start it again), in the same shell as the exports above, so
   it writes to `/tmp/fe-test.sqlite` and not to the database in `.env`:

   ```bash
   php artisan tinker --execute '$e = App\Models\TimetableEntry::where("section_id", 1)->first();
     foreach ([[now(), "19:00", "Makeup for the cancelled class"], [now()->subDays(7), "19:30", "Old makeup"],
               [now()->addDays(21), "18:00", "Makeup in three weeks"]] as [$d, $t, $r])
       DB::table("makeup_classes")->insert(["course_id" => $e->course_id, "section_id" => 1, "teacher_id" => $e->teacher_id,
         "room_id" => $e->room_id, "class_date" => $d->toDateString(), "day_of_week" => $d->format("l"),
         "start_time" => "$t:00", "end_time" => date("H:i:s", strtotime($t) + 3600), "reason" => $r,
         "status" => "scheduled", "created_at" => now()]);'
   ```

   **Same date on both sides:** `now()` here is UTC (`config/app.php`), but the
   page uses the computer's local date. In Pakistan the two differ between
   midnight and 5 a.m., and "today's makeup" would then be yesterday's. Run the
   test with `TZ=UTC` (as in step 2) so both use UTC.

   `EMAIL_PROVIDER=console` writes every email to `storage/logs/laravel.log`
   instead of sending it; the scripts read the 6-digit codes from there.

2. In a second terminal, from `frontend-tests/`:

   ```bash
   npm install
   npm run auth                              # one script; then a fresh database (step 1) before the next
   npm run alerts                            # and so on: one `npm run` per script (package.json)
   TZ=UTC WITH_MAKEUPS=1 npm run timetable   # My Timetable with the makeup checks
   npm run tt-auth                           # the Timetable's staff login and forgot password
   ```

   `npm test` runs every script one after another on the **same** database.
   That breaks the fresh-database rule above (for one, `archive-auth.mjs` changes
   the admin's password that later scripts log in with), so use it only as a
   quick look, never as the result you report.

Each script prints `ok` or `FAIL` per check and ends with `ALL PASSED` or
`N FAILED` (exit code 1).

Settings, if yours differ: `API` (backend address, default
`http://127.0.0.1:8124`), `LARAVEL_LOG`, `SEED_PASSWORD`, `ADMIN_EMAIL`
(default `test.admin@gmail.com`).

"Not implemented: navigation" is hidden on purpose: jsdom can't follow links or
`location.replace()`, so the scripts check what a page saved or showed instead.
