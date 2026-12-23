# Frontend: NUML Timetable

> **numl-timetable repository:** the Archive's pages (past papers, lectures,
> software, GPA, upload review, the dashboards) were removed on 14 Dec. What this
> README calls "the Archive" is now the **student side**: login, signup, forgot
> password, My Timetable, and the admins' Students page. A student's home is
> My Timetable; an admin's is the Students page.

Plain HTML, CSS and JavaScript. No build step.

```bash
cd frontend
python -m http.server 8000
```

Open <http://localhost:8000/html/index.html>. Use `localhost`, not a LAN IP:
mock login hashes passwords with `crypto.subtle`, which browsers only allow on
`https://` or `localhost`.

## Two systems, two sessions

| | NUML Archive | Timetable Automation |
|---|---|---|
| Pages | `html/*.html` | `html/timetable/*.html` |
| Scripts | `js/common.js` + page scripts | `js/timetable/*.js` (never loads `common.js`) |
| Login | students: NUML email only (never a roll number or ID); admins: their own page | staff only: email or staff ID (`identifier`) + password; students are handed to the Archive's login |
| Browser storage | `numlToken` + `numlUser` | `ttAuthToken` (the JWT only, no profile) |

The landing page (`index.html`) and the Archive dashboard each have one link to
`html/timetable/timetable-login.html`.

## Archive login and signup (decided 30 Nov)

The Archive is for students and run by the admins.

| Page | Who | Notes |
|---|---|---|
| `login.html` | students | turns admins to `admin-login.html`, teachers, HODs and coordinators to the Timetable |
| `admin-login.html` | admins | personal emails; no signup; "Forgot password?" sends the code to that personal email |
| `signup.html` | students | NUML student email only, code by email; the server refuses the rest |
| `forgot-password.html` | students; admins with `?for=admin` | code to the account's email; `?for=admin` leads back to the admin login |
| `my-timetable.html` | students | their section's week and makeup classes, with the same login (no second login); staff and admins are pointed to the Timetable app |
| `admin-students.html` | admins | find a student (name, email, login ID or roll number); correct or free a roll number (signup tells a student whose roll number is taken to ask an admin); set a password for an account with no email |

Both login pages call the same `POST /api/auth/login` and check the role the
server returns; a wrong-side login's token is thrown away. The role comes from
the database, so the second page is for clarity, not security. Admin accounts
are made with `php artisan admin:create` (backend-php/DEPLOY.md).

### Software and Tools

`tools-resources.html` reads the list from `GET /api/software-resources` (admins keep
it since 3 Dec; the 60 tools that were written into `js/resources.js` are now the
backend's starting list, `backend-php/database/data/software-defaults.json`).
Admins see a form to add a tool and Edit / Delete on each card. Mock mode reads
`mock/software-resources.json` (the same 60) and has no form.

### GPA Calculator and the saved record

`gpacal.html` calculates in the page, on NUML's scale (A+ and A 4.00 ... D 1.00).
A logged-in student can also **save a semester** (each course needs its code,
`POST /api/gpa/records`) and see **My Saved Record**: every saved semester with its
GPA and the CGPA they add up to (`GET /api/gpa/summary`, the same scale on the
server since #145), delete a course, and start the CGPA tab from the record.
Mock mode keeps the calculator only.

### Notifications in the Archive

Every page a student or admin logs in to has a bell (`js/bell.js`, after
`common.js` and `api.js`): on the dashboards it sits in their own header
(`<div id="numlBellSlot">`), on the other pages in the nav bar before the name.
Students hear about their section's swaps and makeup classes and about their
uploads; admins about uploads waiting for review. It asks
`/api/notifications/unread-count` every 15 seconds while the tab is visible and
loads the list only when it is opened, like the Timetable's bell. Mock mode has
no notifications, so no bell.

## Timetable pages and who may open them

The Timetable is for **staff** (teachers, HODs, coordinators, admins).
**Teachers sign up** on `signup.html` with their NUML email (`name@numl.edu.pk`,
code by email, decided 3 Dec) and are teachers at once. HOD and coordinator
(one of each per department) are set later by an admin (a coordinator can only
hand over to a teacher); admins come from `admin:create`. A student who logs in here, or opens
any Timetable page with an old session, is **handed to the Archive's My
Timetable** with the same token (`TTApi.studentToArchive`): no second login.

| Page | student | teacher | hod | coordinator | admin |
|---|:-:|:-:|:-:|:-:|:-:|
| `timetable-login.html` | handed to the Archive | public | public | public | public |
| `signup.html` (teachers; code by email) | pointed to the Archive's | public | public | public | public |
| `forgot-password.html` (code by email; staff with an email) | Archive's own page | public | public | public | public |
| `timetable.html` (week, Mon to Sun) | handed to the Archive | start | start: "HOD Dashboard", their week under four counts: weekly classes, department teachers, pending timetables, unread notifications (R29-R31, image 6) | yes | no |
| `swaps.html` (request a swap; accept or decline one asked of you, R52) | no | yes | yes (R33, R40) | yes (Q6) | no |
| `swap-approvals.html` ("Approvals": swaps once the other teacher accepted, and makeup requests, R53) | no | no | yes; only the coordinator's own swaps and makeups (Q6) | yes | yes |
| `makeup.html` (find slots; ask for one: a request the coordinator approves, Q11; the HOD approves the coordinator's own, Q6) | no | yes | yes (R37) | yes | no |
| `empty-rooms.html` (free rooms at a time: no class, no makeup) | no | yes | no (Q7, 18 Dec) | yes | yes |
| `department.html` (My Department: staff, uploads, rooms, sections' student counts, events; role buttons for admins only, Q8) | no | no | no (Q7, 18 Dec: the HOD writes no department data) | start | yes, any department |
| `dept-timetable.html` (the department's week by program, semester, shift, section; add, change, remove a class; PHP backend) | no | no | view only (R2-R4), any department from the picker (R7, Q10) | yes, in a draft the HOD approves (R8, R50: start, change, send, discard; the HOD's note when rejected) | yes, live, any department (Q5) |
| `timetable-review.html` (the coordinator's draft: the week with added and changed classes marked, what it removes; approve, or reject with a note; R49; PHP backend) | no | no | yes, own department (R11-R20) | no | yes, any department (Q5) |
| `coordinator-management.html` (the department's teachers and coordinator; appoint or remove the coordinator; PHP backend) | no | no | yes (R23-R28) | no | no (My Department's Staff tab) |
| `admin.html` (link to backend `/docs`) | no | no | no | no | start |

Every page calls `TT.init({ allowed: [...] })` (`js/timetable/tt-layout.js`):
no token goes to the login, `GET /api/auth/me` decides the role, and a role that
is not allowed gets a refusal card without the page's data ever being loaded.
This only decides what is shown. The backend's 403 is what protects data.

## Mock mode vs real backend

One switch: `API_BASE` in `js/timetable/tt-config.js` (and the Archive's own in `js/api.js`). Both point at the deployed backend; set them to `""` for mock mode.

- `""` (default): **mock mode**. `js/timetable/tt-mock.js` answers requests
  from `mock/db/*.json`.
- `"http://localhost:8000"` (or the deployed URL): every request goes to the
  FastAPI backend with `Authorization: Bearer <token>`. CORS must allow the
  frontend's origin.

### Mock mode is a stand-in, not security

It runs in the browser, so anyone can change it. It exists so the UI can be
built and demoed before the backend runs. It still behaves like the API:

- Passwords are checked against `mock/db/users.json` (SHA-256 of
  `identifier:password`). A wrong password returns **401** and shows an error.
- Tokens are random and only valid in the mock's session table. A value typed
  into `localStorage` by hand gets a 401 and the user is sent to the login.
- Role checks, status codes and error texts are copied from
  `backend/app/routers/`. Responses are cut down to the Pydantic schema fields.
- Changes (swaps, approvals, bookings, read notifications) are kept in
  `sessionStorage` for the current tab. Close the tab to reset the demo.

### Demo accounts (mock mode only)

| Role | Roll number / Staff ID | Password | Notes |
|---|---|---|---|
| student | `Se-9244330` | `student123` | section #1 (BSSE-5A) |
| student | `cs-9255101` | `student123` | section #3, CS department |
| teacher | `tr-100201` | `teacher123` | SE department, teacher #1 |
| teacher | `tr-200401` | `teacher123` | CS department, teacher #4 |
| hod | `hod-100301` | `hodpass123` | SE department, also teacher #2 |
| coordinator | `crd-100302` | `coordpass1` | SE department, no teacher record (shows the "not linked" message) |
| admin | `adm-100001` | `adminpass1` | |

Try: as `tr-100201`, swap *Mon 08:30 SE-311* with *Mon 10:00 SE-312* (409:
teacher clash), then *Wed 10:00 SE-311* with *Wed 08:30 SE-315* (pending). With
the PHP backend, log in as `hod-100301` (that class is hers) and accept it under
"Requests to you", then as `crd-100302` approve it; the teacher's week changes
and the bell shows "approved". Mock mode skips the accept step and the
coordinator approves straight away.

## Backend gaps the frontend works around

Found while reading `backend/app/` (8 Nov 2026). The frontend follows the code,
not the docs, and these need backend changes before real mode works:

1. **`/api/auth/me` returns only `{id, name, role}`.** The timetable page needs
   the student's `section_id` and the teacher's `teacher_id` (and swaps use
   `department_id`). Mock mode adds these three fields; in real mode the pages
   show "your account is not linked" until `UserOut` includes them.
2. **The backend cannot start yet:** `app/main.py` is empty, `app/config.py`,
   `app/dependencies.py` and the top-level `database` module do not exist,
   and `get_current_user` is not defined anywhere.
3. `User` has `email` but no `identifier` column, while `routers/auth.py`
   queries `User.identifier`.
4. `swap_service.py` and `conflict_checker.py` use `entry.day`; the model
   column is `day_of_week`. `conflict_checker` reads
   `scheduler_rules.HARD_CONFLICT_TYPES`, which does not exist.
5. FastAPI has no `/api/sections` or `/api/teachers` endpoint, so there sections
   and teachers are shown as `Section #id` / `Teacher #id`. The PHP backend has
   both (and mock mode answers them), so names are shown.
6. (PHP backend, 18 Dec) Anyone who teaches requests swaps: teacher, HOD, coordinator.
7. A swap exchanges the times of two existing classes; there is no "move to a
   new day/time/room" request.
8. Swap notifications (PHP backend, 18 Dec, Q9): a request tells only the other
   class's teacher, by name; an acceptance or decline tells the requester; a
   rejection tells the two teachers; an approval the two teachers and both
   sections' students. Booking a makeup sends no notification
   (`recipients_for_makeup` is never called).
9. The makeup solver sorts rooms by capacity then name, so a lab can be the
   "recommended" room for a lecture course.
