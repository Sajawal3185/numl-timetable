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
| `department.mjs` | My Department: a coordinator's staff (linking a teacher record, no role buttons), a sections list and a timetable checked then saved, a room added and edited (shared rooms read-only), an event added and deleted; a HOD without the Staff tab; an admin's department picker; a check that answers after the file, kind or department changed opens nothing; an admin editing a shared room, giving it to a department and making it shared again, and adding, editing and deleting a university-wide event; no role buttons for a coordinator and the API refusing a hand-over (Q8); an admin setting the HOD. Needs the backend PRs #136, #137 and #138 (and the same fresh database: run each script on its own fresh copy) |
| `dept-timetable.mjs` | Replace on upload, by the coordinator into the draft (R8): the check says how many classes the draft drops (and removes nothing), changing Replace closes Save, Save asks first (No keeps everything), live keeps its 12 until the HOD approves (through the API), then SE's 12 seeded classes are replaced by the file's 4 and CS's are untouched. The Department Timetable page: program, semester and shift read from the section names, each filter narrowing the next; a section's week with names; live has no Add/Change/Remove for the coordinator, who starts a draft; add a class (end before start refused in the page, a clash naming the class in the way, nobody told until approval), change one (moved to another day and room), remove one (asks first), send it (read-only while pending), the HOD approves and the teacher is told; a class added for BSSE-5A shows in the student's My Timetable once approved; a teacher refused, a HOD allowed, an admin's department picker (`?department=`); mock mode. Needs the timetable edit PR |
| `section-counts.mjs` | Student counts: a timetable upload makes a section with none; the makeup search shows the server's sentence (no "Please check the form", no "None"); the Sections tab (`#sections`) lists SE's sections, marks and counts the missing one, refuses 0, saves two at once with Save all and one with Enter; the search then finds slots, only inside the section's shift hours (one period is the default), and an empty result (3 hours) says why; a HOD has the tab, a teacher's PUT gets 403. Needs the section count PR |
| `admin-students.mjs` | The admins' Students page: every student listed, the department filter, a password set for a no-email roster account (and the student logs in with it), a roll number corrected, found by search, refused for a second account, then freed; a student moved to another section and back; linked from the admin dashboard; students kept off. Needs #143 |
| `empty-rooms.mjs` | Empty Rooms: opens on today's next hour; a room busy in the timetable (and free just before, which needs 24-hour times); no room big enough; end before start; a room taken by a booked makeup class; the department's rooms vs all rooms. Needs #137 and #146 |
| `coordinator-management.mjs` | Coordinator Management (R23-R28 of web_hod.docx): the HOD sees SE's coordinator and teachers only (not themselves, another department or the admin); Make coordinator closed while SE has one; Remove asks first (Cancel changes nothing), then the same tokens' next `/api/auth/me` and page load show the new roles; teachers, coordinators and admins refused; mock mode shows the nav link and a notice |
| `swap-flow.mjs` | The swap flow (R33-R36, R40, R52; Q4, Q6): a teacher asks and the card says who must accept; the coordinator sees it with Approve closed and Reject open; the HOD opens Swap Requests and accepts under Requests to you; the HOD's Swap Approvals lists none of these; the coordinator approves; the HOD asks and the teacher declines with a note, which the HOD's card shows; a coordinator with no teacher record is told so; an admin has no Swap Requests page |
| `makeup-requests.mjs` | Makeup requests (R37, R38, R53; Q6, Q11): a teacher asks for a slot (sent to the coordinator, not on any timetable yet, can be cancelled); the coordinator approves it under Makeup requests on Approvals (on the timetable then); the HOD asks and the coordinator's Reject needs a note, which the HOD's card shows; the HOD's Approvals lists no teacher's request; a teacher cancels a request |
| `exemption-requests.mjs` | Class change requests (once one-date exemptions): the teacher's form has a day and a time, no date; a clashing time is sent with no word about the clash; the coordinator's card names the class in the way and keeps Accept closed; Reject needs a note, which the teacher reads; a taken room is solved by choosing a free one; accepting moves the class on the live timetable and warns first about an open draft; the HOD's Approvals has none of it and says coordinator, never teacher |
| `timetable-review.mjs` | Drafts and Timetable Review (R8-R22, R49, R50; Q2, Q3, Q5): the coordinator starts a draft (live read-only, Send closed with no change), adds and changes a class in the page, live untouched, sends it, the HOD is told; teachers, students and the coordinator get no review page and 403 on drafts; the HOD's review marks the added and changed classes, "Only what changed", Reject needs a note, the coordinator reads it, changes the draft and sends it again; Approve asks first, then live has it and the teacher's week shows it, a second approval is 409; a draft older than live (an admin's change) is refused with the reason and discarded from the page; a hand-made class that now clashes with another department's is refused by name; an admin sees any department's draft; mock mode notice |
| `hod-dashboard.mjs` | The HOD's one dashboard (R29-R32, R6, R7; Q6, Q7, Q10, Q13): the HOD's exact nav (image 6's pages plus Approvals) and start page; the teacher's nav and page unchanged; the HOD Dashboard's four counts against the API, Pending Timetables and New Notifications going up when the coordinator sends a draft; Department Timetable's picker for the HOD, another department's week read-only (no Add, Change or Remove; a PUT is 403), `?department=`; the coordinator still without a picker; mock mode without counts |
| `hod-notifications.mjs` | HOD notifications and the login popup (R41-R48; Q12): a makeup request tells the HOD nothing, its approval tells the HOD by name; a staff login (teacher, HOD, coordinator, admin) makes the popup due, a student's login and an already-signed-in visit do not; the HOD's popup lists the unread notifications with Close only, marks nothing read, and does not come back on a reload; Escape closes it; the coordinator's and admin's start pages show it (stubbed list); no popup with nothing unread; the bell counts and lists the HOD's notification with Mark as read only |
| `department.mjs` | My Department: a coordinator's staff (linking a teacher record; no Make HOD or Back to teacher buttons, the HOD is an admin's to set), a sections list and a timetable checked then saved, a room added and edited (shared rooms read-only), an event added and deleted; a HOD without the Staff tab; an admin's department picker; a check that answers after the file, kind or department changed opens nothing; an admin editing a shared room, giving it to a department and making it shared again, and adding, editing and deleting a university-wide event; a coordinator handing over and then refused as a teacher. Needs the backend PRs #136, #137 and #138 (and the same fresh database: run each script on its own fresh copy) |
| `dept-timetable.mjs` | Replace on upload: the check says how many classes go (and removes nothing), changing Replace closes Save, Save asks first (No keeps everything), then SE's 12 seeded classes are replaced by the file's 3 and CS's are untouched. The Department Timetable page: program, semester and shift read from the section names, each filter narrowing the next; a section's week with names; add a class (end before start refused in the page, a clash naming the class in the way, the teacher notified), change one (moved to another day and room), remove one (asks first); a class added for BSSE-5A shows in the student's My Timetable; a teacher refused, a HOD allowed, an admin's department picker (`?department=`); mock mode. Needs the timetable edit PR |
| `section-counts.mjs` | Student counts: a timetable upload makes a section with none; the makeup search shows the server's sentence (no "Please check the form", no "None"); the Sections tab (`#sections`) lists SE's sections, marks and counts the missing one, refuses 0, saves two at once with Save all and one with Enter; the search then finds slots, only inside the section's shift hours (one period is the default), and an empty result (3 hours) says why; a HOD has the tab, a teacher's PUT gets 403. Needs the section count PR |
| `admin-students.mjs` | The admins' Students page: every student listed, the department filter, a password set for a no-email roster account (and the student logs in with it), a roll number corrected, found by search, refused for a second account, then freed; a student moved to another section and back; linked from the admin dashboard; students kept off. Needs #143 |
| `empty-rooms.mjs` | Empty Rooms: opens on today's next hour; a room busy in the timetable (and free just before, which needs 24-hour times); no room big enough; end before start; night times refused (working hours 08:00 to 19:10, Monday to Friday); a room taken by a booked makeup class; the department's rooms vs all rooms. Needs #137 and #146 |
| `swaps.mjs` | Swap Requests: makes its own scenario (two test sections from a small upload, then classes added through the API) around one of Dr. Ahmed Raza's classes, and checks the page against the server: a class at the same day and time and a second session of the same class are not offered (the server says 400), a clashing class is under "Would clash" with its count (the server says 409) and its clash is shown in plain words with Send off, choosing a clash-free class clears that message and turns Send on, and sending it is accepted (pending on the server) |
| `times.mjs` | Times on Swap Requests, Swap Approvals and both bells are shown in Pakistan time (UTC+5), not the API's UTC, whatever the browser's time zone. Needs no backend |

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
   npm run students                          # and so on: one `npm run` per script (package.json)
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
