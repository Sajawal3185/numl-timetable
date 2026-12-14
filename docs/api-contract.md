# API contract

The single source of truth for every endpoint. If code and this file disagree, that is a bug: fix one of them in the same PR.
FastAPI's live docs at `/docs` can be used to check it.

**Pending tags.** Something marked *(pending BE-xx)* or *(lands with BE-xx)* is decided but not in `main` yet, so the code differs from this file until that PR merges. The PR that delivers it removes the tag.

## Rules for everyone

- **URLs:** every endpoint is `{API_BASE}/api/...`. Bodies are JSON, except file uploads (multipart). In the frontend, `API_BASE = null` switches to the mock files.
- **Tokens** expire after 60 minutes (`ACCESS_TOKEN_EXPIRE_MINUTES`). There is no refresh token: on any `401` the frontend sends the user back to the login page.
- **Auth:** every endpoint except `POST /api/auth/login`, `POST /api/auth/activate`, the signup and forgot-password endpoints (section 2) and `GET /api/health` needs `Authorization: Bearer <JWT>`. Roles (lowercase): `student`, `teacher`, `hod`, `coordinator`, `admin`. The role always comes from the database, never from the request.
- **Who runs what** (decided 3 Dec): `admin` is the project team (accounts made by the `admin:create` command, never through the API): every department in the Timetable, and the Archive's reviewers. Each department has **one `coordinator`** (its Timetable admin: users, HOD, timetable, swaps, makeups, events) and **one `hod`**; both are promoted teachers and work only on their own department. Coordinators have no Archive powers. Below, "hod, coordinator" on a department's data means *of that department*.
- **Coordinator, on purpose** (review of #136): a coordinator may make a teacher of their department its `hod`, and may change the department's HOD back to `teacher` (one coordinator records the HOD the department names). A coordinator's own upload is published at once, like a HOD's (`Roles::STAFF`); the Archive's student + admin rule (#140) then closes uploads to coordinators altogether. A coordinator links only teacher records **of their own department**: a teacher record with no department is `403` "That teacher record belongs to another department" for them; an admin gives it a department or links it.
- **Errors** look like `{"detail": "message"}`. Validation errors (422) carry a list in `detail`. A role that is not allowed gets `403 {"detail": "You do not have permission for this action"}`. Swap conflicts (409) carry an object: `{"detail": {"message": "...", "conflicts": [...]}}`.
- **Formats:** dates `YYYY-MM-DD`; times `HH:MM` (24 hour); days `Monday` ... `Sunday` (short forms like `Mon` are accepted only in query strings); timestamps ISO 8601.
- **Pagination:** list endpoints take `skip` and `limit`. Exam papers and materials also return `X-Total-Count`.
- **Updates** use `PUT` with any subset of fields. The only `PATCH` is marking one notification read.
- **Changing this file:** any PR that adds or changes an endpoint, a field or a status code updates this file in the same PR, and the PR reviewer checks it (add "API contract updated" to the PR checklist).

## 1. Health

| Method | URL | Who | Notes |
| --- | --- | --- | --- |
| GET | `/api/health` | anyone, no token | `200 {"status": "ok"}`. Used by the host's health check. |

## 2. Authentication (`auth.py`)

| Method | URL | Who | Body | Success | Errors |
| --- | --- | --- | --- | --- | --- |
| POST | `/api/auth/login` | anyone | `{identifier, password}` | `200 {token, user}` (user object below) | `401 Invalid credentials` (same message for unknown user, wrong password, not activated, disabled) |
| POST | `/api/auth/activate` | anyone | `{identifier, new_password}` (8+ chars, max 72 bytes) | `200` same as login | `400 This account cannot be activated` (not on the roster, not a student, already has a password) |
| GET | `/api/auth/me` | any user | | `200` user object | `401` |
| PUT | `/api/auth/me/section` | student | `{section_id}` | `200` user object, with the new `section_id` and that section's `department_id` | `401`; `403` not a student; `422` section missing or gone (`"That section no longer exists. Reload and choose again."`) |
| POST | `/api/auth/users` | admin | `{name, identifier, password, role, department_id}` (password 8+ chars; `role` is `teacher`, `hod` or `coordinator`, never `admin`; `department_id` is **required when `role` is `hod` or `coordinator`**) | `201` user object | `403`, `400` bad role, `400` `hod`/`coordinator` without `department_id` or unknown department, `409` identifier exists, or the department already has a HOD / coordinator |

`identifier` is the login key: the roll number for students (for example `se-9244330`), and the staff identifier for staff. It is trimmed and lowercased before use. Send `Authorization: Bearer <token>` afterwards.

Students on the roster activate their account with `/activate`, and an admin creates staff accounts with `POST /api/auth/users`. The PHP backend also has self-signup (below): students on the Archive's page, teachers on the Timetable's (since 3 Dec; between 30 Nov and 3 Dec it was students only). HODs, coordinators and admins never sign up themselves.

### Signup and forgot password *(PHP backend only; all public)*

The email decides the role; a `role` in the body is ignored. Emails are trimmed and lowercased. Students sign up on the Archive's page, teachers on the Timetable's (decided 3 Dec); the endpoints are the same.

- **Student:** `numl-f24-26789@numls.edu.pk`, or `numl-isb-f25-23367@numlit.edu.pk` (campus code, then the term). They log in with the part before `@` or the full email.
- **Teacher:** `name@numl.edu.pk` (`signup.staff_domains`, env `SIGNUP_STAFF_DOMAINS`, default `numl.edu.pk`). Body `{email, name, password, department_id}`; it makes a `teacher` with no approval step, who logs in with the full email. **Assumption:** only staff have `@numl.edu.pk` inboxes (students get `@numls.edu.pk` or `@numlit.edu.pk`). Not yet checked with the university IT office whether assistants, visiting staff or alumni keep one; if they do, they can sign up as teachers too. Such a teacher sees only what any teacher sees, and no teacher uses the Archive (students' and admins' since #140), so an unlinked one can upload or change nothing there. A coordinator or admin links them to their teacher record (`PUT /api/admin/users/{id}`), unless the department's teachers list already has that email. `SIGNUP_STAFF_DOMAINS=` (empty) closes teacher signup: such an email then gets `400` "Signup is for students…". A variable that is set but empty counts as set (Laravel's `env()` ignores the default then), so for the default the variable must not exist on Render at all.
- **Refused with 400:** an `@numls.edu.pk` or `@numlit.edu.pk` address that fits no student pattern, any other domain (the part after `@` must equal a listed domain: `mail.numl.edu.pk` and `fakenuml.edu.pk` are refused), and a staff email with a `+` in it (one mailbox, one account). While teacher signup is closed, a staff signup already under way is refused too (verify and resend answer `400`). Nobody gets HOD, coordinator or admin from signup.

New formats are one line in `config/timetable.php` (`signup.student_patterns`). Codes are 6 digits, work for 10 minutes and only once, and are sent at most once a minute per email. **5 wrong tries lock the email for an hour, counted from the 5th try.** Wrong tries carry over to a new code (a resend or a fresh signup does not reset them), so nobody can guess a code for someone else's email. While an email is locked no code is sent: signup and resend-code answer `429`, forgot-password still answers `202` but sends nothing. New codes don't move the lock, so nobody can keep someone else locked out by asking for codes. **Known trade-off:** once the hour is over, someone can lock the email again with 5 more wrong tries. The person guessing and the real owner look the same to a per-email lock; it costs them 5 requests an hour per email. On top of that, signup, verify, resend, forgot and reset share a limit of **120 requests a minute per address** (`SIGNUP_PER_ADDRESS_PER_MINUTE`; `429 {"detail": "Too Many Attempts."}` with `Retry-After`, which CORS exposes to the pages); `signup-options` is not limited. 120 because campus Wi-Fi puts many students behind one address and one signup is 3 or 4 requests. **Known trade-off:** the limit is per address, so one noisy device behind the campus NAT can use it up for everyone on that address for the rest of the minute. The address is Cloudflare's `CF-Connecting-IP` ([Cloudflare: "the client IP address connecting to Cloudflare"](https://developers.cloudflare.com/fundamentals/reference/http-headers/#cf-connecting-ip); Render puts [Cloudflare in front of every service](https://render.com/docs/ddos-protection)). On staging (28 Nov) Cloudflare answered `403` to a request that arrived with that header already set, so a client couldn't choose it. Neither Cloudflare nor Render documents that, so it is a tested behaviour, not a guarantee. If it changed, the per-address limit would get easier to spread out; the per-email and per-account limits don't use the address. Without the header (local runs, CI, tests) it is `$request->ip()` (`App\Support\ClientIp`). An email lock is told apart by its own detail, `"Too many attempts. Try again later."`, and by having no `Retry-After`.

**Known trade-off (rare):** every check takes a try before comparing, and a right code gives it back. With 4 wrong tries already, a right code briefly counts as the 5th; a wrong guess arriving in that instant locks the email. The right code still works, but if what it unlocks then fails (a database error), its owner waits out the hour. **Codes are used up safely:** verify-email and reset-password delete the code only if it is still the one they checked, in the same transaction as the account or the password. If a resend replaced it in between, they answer `400` and change nothing, and the new code still works.

- **One account per email and per roll number** (unique in the database too). The `409`s let anyone find out whether an email or a roll number is registered. That is on purpose, for roll numbers as much as emails: a student who already has an account needs to know to log in instead. Login and forgot-password never reveal it. If someone else signed up with a student's roll number, an admin frees or corrects it with `PUT /api/admin/users/{id}` `{roll_number}`.
- **No email on the account** (staff an admin created, roster students): forgot-password can't reach them, so it still answers `202` but sends nothing. An admin sets a new password with `PUT /api/admin/users/{id}` `{password}`. That works only for accounts with no email, and never for an account that is an admin when the request arrives. It is not a barrier against a rogue admin (admins may change each other's roles, so one could demote first in another request); it keeps admin passwords out of that screen, and the log records every role change and password set.

| Method | URL | Body | Success | Errors |
| --- | --- | --- | --- | --- |
| GET | `/api/auth/signup-options` | | `200 {departments: [{id, name, code}], sections: [{id, name, department_id}], staff_signup: bool, staff_domains: [string]}`. `staff_signup` is false (and `staff_domains` empty) when `SIGNUP_STAFF_DOMAINS` is empty: teacher signup is closed | |
| POST | `/api/auth/signup` | `{email, name, department_id, password, section_id, roll_number}` (`se-9244330`) | `202 {email, kind, expires_in}`; a code is emailed, nothing is an account yet. `kind` is `"student"` or `"staff"` (a teacher signup) | `400` not a NUML email ("Use your NUML email (ending in @…)."; while teacher signup is closed, "Signup is for students…", and staff emails are refused too), a staff email with `+`, or an unknown student format, `409` the email or the roll number has an account, `422` department, section or roll number, `429` within a minute of the last code or the email is locked, `503` the email couldn't be sent |
| POST | `/api/auth/verify-email` | `{email, code}` | `200 {token, user}`, like login | `400` wrong code, the signup expired, or a newer code replaced it meanwhile, `409` the email or roll number got an account meanwhile, `429` too many tries, `503` the database stayed busy (a deadlock 3 times running; nothing was saved, the same code works again) |
| POST | `/api/auth/resend-code` | `{email}` | `202` | `400` no open signup, `429` within a minute, the email is locked, or another resend for it is being sent at the same moment |
| POST | `/api/auth/forgot-password` | `{identifier}` (ID or email) | always `202 {detail}`, so it can't reveal which accounts exist | `429` only from the per-address limit |
| POST | `/api/auth/reset-password` | `{identifier, code, new_password}` | `200 {detail}`; every older token stops working | `400` wrong code, a newer code replaced it meanwhile, or unknown account (same message), `422` an admin's new password is under 12 characters (checked only after the code, so it reveals nothing; the code still works), `429` too many tries |

**Admin passwords are 12 characters at least, everyone else's 8** (`Security::minPassword`, one place). That covers every way an admin password is set: reset-password, `admin:create` and `admin:reset-password`. The API makes no admins (`POST /api/auth/users` and `PUT /api/admin/users/{id}` refuse `role: "admin"`), `PUT /api/admin/users/{id}` never sets an admin's password, and there is no change-password endpoint, so every admin password is 12+ from the start.

**Known trade-off (admins):** the login limit of 30 tries a minute per account counts tries from any address, so someone who knows an admin's email can keep that admin throttled out by sending wrong passwords from 3 or more addresses (each address alone stops at 10 a minute, and a refused try doesn't count towards the account). `admin:reset-password` doesn't end it, because the limit counts tries, not passwords. Restarting the service on Render clears the counters (they are in its file cache), and the other admins are never affected (DEPLOY.md).

User object: `{id, name, role, identifier, department_id, section_id, teacher_id}`. `department_id`, `section_id` and `teacher_id` are `null` when they do not apply; `teacher_id` is the `Teacher` row linked to this account, used to load a teacher's own timetable.

## 3. Swap requests (`swaps.py`)

| Method | URL | Who | Notes |
| --- | --- | --- | --- |
| POST | `/api/swap-requests` | teacher (owner of the class) | body `{entry_id, target_entry_id, reason?}`. `201` returns the swap plus `warnings: [{type, entry_id, detail, severity}]` (soft conflicts do not block). `400` same class twice, both classes are the same course for the same section, or *(PHP)* both are already on the same day and times (`"Both classes are already on the same day and time; swapping them changes nothing"`), `403` not your class, `404` entry missing, `409` hard clash (with `conflicts`) or a pending swap already exists |
| GET | `/api/swap-requests` | teacher, hod, coordinator, admin | teacher: own requests; hod and coordinator: pending requests of their department; admin: all pending |
| POST | `/api/swap-requests/{id}/approve` | hod or coordinator (same department as the requester), admin | optional body `{note?}`. `403` not allowed to decide (including your own request), `404`, `409` already decided or a hard clash now |
| POST | `/api/swap-requests/{id}/reject` | hod or coordinator (same department), admin | body `{note}` (required, not blank). Same errors as approve |
| POST | `/api/swap-requests/{id}/cancel` | teacher (the requester) | `403` not the requester, `409` already decided |

Swap object: `{id, requester_teacher_id, entry_id, target_entry_id, status (pending/approved/rejected/cancelled), reason, decided_by, decided_at, decision_note, created_at}`. An approved swap exchanges the day and times of the two entries; each keeps its own teacher, section and room.

## 4. Makeup classes (`makeup.py`)

| Method | URL | Who | Notes |
| --- | --- | --- | --- |
| POST | `/api/makeup/find-slots` | teacher, hod, coordinator, admin | body `{section_id, teacher_id, course_id, duration_minutes? (30-240, default 60), preferred_room_id?, days?, term?}`. Returns `[{day_of_week, start_time, end_time, recommended_room, fallback_rooms, soft_warnings}]`; room object `{room_id, room_name, capacity, room_type, building, is_preferred}`. `403` not allowed to act for this teacher (see below), `422` bad day (*(PHP)* Saturday or Sunday: `"Makeup classes are held Monday to Friday, not on Saturday"`) or unknown section/teacher/course, and *(PHP)* when no room can be chosen at all: the section has no student count (`"BSSE - B34 VI-A-Mor has no student count yet, so no room can be checked for size. ..."`), no room of the right kind (lab or lecture), none of them has a capacity, or none is big enough. An empty list means rooms exist but every time is taken. *(PHP)* Times follow the section's shift, read from the timetable: the department's sections with the same shift in their name (`Mor`, `Eve`, or none) whose classes overlap the section's own hours. A slot starts at one of their class start times and ends by their latest end (a morning section never gets 13:30). With no classes to read from, the fixed times 08:00-15:00, closing 16:30, are used |
| POST | `/api/makeup` | teacher, hod, coordinator, admin | body `{course_id, section_id, teacher_id, room_id, day_of_week, start_time, end_time, class_date?, reason?, term?}`. `201` returns the makeup. `403` not allowed to book for this teacher, `404` something not found, `409` room too small or capacity unknown, wrong room type (a lab course needs a lab room, a lecture course cannot use a lab), a room of another department (a section uses its own department's rooms and the shared ones), a clash, or the room was booked by someone else a moment ago, `422` end before start, bad day (*(PHP)* makeups are Monday to Friday only), or a `class_date` that isn't on `day_of_week` |
| GET | `/api/makeup` | any user | query: `section_id`, `teacher_id`. Only `scheduled` ones. A student gets their own section's only: no `section_id` means theirs, another section is `403` "Students can only see their own section's classes", and a student with no section gets `[]` |

Who may act for which teacher: a teacher only for their own `Teacher` record, a HOD or coordinator for any teacher in their own department, an admin for anyone.

Makeup object: `{id, course_id, section_id, teacher_id, room_id, class_date, day_of_week, start_time, end_time, reason, status (scheduled/cancelled)}`.

## 5. Notifications (`notifications.py`)

Every call only sees the logged-in user's own notifications.

| Method | URL | Who | Notes |
| --- | --- | --- | --- |
| GET | `/api/notifications` | any user | query: `unread_only` (default false), `limit` (1-200, default 50) |
| GET | `/api/notifications/unread-count` | any user | `{count}` |
| PATCH | `/api/notifications/{id}/read` | any user | `404` if missing or not yours |
| POST | `/api/notifications/read-all` | any user | `{updated}` |

Notification object: `{id, type (schedule_changed/swap_requested/swap_approved/swap_rejected/makeup_added; PHP also upload_pending/upload_approved/upload_rejected), message, related_id, is_read, created_at}`.

## 6. Rooms and reference data (`rooms.py`)

| Method | URL | Who | Notes |
| --- | --- | --- | --- |
| GET | `/api/rooms` | any user | query: `min_capacity`, `building`, `search`, `department_id` (that department's rooms and the shared ones), `skip`, `limit` |
| GET | `/api/rooms/empty` | any user | query: `day` and/or *(PHP)* `date` (`YYYY-MM-DD`; one of them required, and they must agree: `422` "2026-12-16 is a Wednesday, not a Thursday"), `start`, `end` (required), `min_capacity`, `department_id` (as above). *(PHP)* `start`/`end` are 24-hour `HH:MM` (`07:00` is morning; `7:00` works too; seconds are dropped; `23:59`, not `24:00`, for the end of the day); `7pm` or `7:00 PM` are `422` (the old 12-hour reading made `07:00` mean 7 PM). Rooms with no class overlapping `[start, end)`: no timetable entry that weekday and, *(PHP)* no scheduled makeup class at that time, counting an undated makeup every week and a dated one only on its date. Without `date`, the date is the next such weekday from today (Pakistan time; today counts), so a makeup booked for a later week doesn't hide a room that is free now. Smallest first, rooms with unknown capacity last |
| GET | `/api/rooms/{id}` | any user | 404 if missing |
| POST | `/api/rooms` | hod, coordinator, admin | body `{name, capacity, building?, room_type? (lecture/lab), department_id?}`. Left out, `department_id` is the HOD's or coordinator's own department, and shared (`null`) for an admin. `400` unknown department, `403` "You can only manage your own department's rooms" (another department, or shared), `409` if name exists |
| PUT | `/api/rooms/{id}` | hod, coordinator, admin | any subset of the body above. A HOD or coordinator only for their own department's rooms (`403` otherwise, shared rooms included) |
| POST | `/api/departments/{id}/import/{kind}` | hod, coordinator (of that department), admin | *(PHP backend only)* A department's list from a file; `kind` is `teachers`, `courses`, `sections` or `rooms`. Multipart form: `file` (.xlsx/.xls/.csv/.pdf, max 10 MB), `dry_run` (missing or blank means `true`: only the report; saving needs `false`). See below. `400` a file that can't be read (our readers say why, e.g. a scanned PDF; other errors get one plain message, the details are only logged), `403` another department, `404` unknown department or kind, `422` more than 2000 rows, `429` more than 60 imports an hour per account (shared with the timetable import; a check and a save count as two) |
| GET | `/api/departments` | any user | `[{id, name, code}]` |
| GET | `/api/courses` | any user | query: `department_id`, `search`, `skip`, `limit` |
| GET | `/api/sections` | any user | query: `department_id`. Returns `[{id, name, department_id, student_count}]` by name. Lets the frontend offer "pick a section" and show section names *(PHP backend only)* |
| PUT | `/api/sections/{id}` | hod, coordinator (own department), admin | body `{student_count}` (1-1000). Makeup classes pick rooms by it; a section made by a timetable upload has none. Returns `{id, name, department_id, student_count}`. `403` "You can only change your own department's sections", `404` "Section not found", `422` *(PHP backend only)* |
| GET | `/api/teachers` | any user | query: `department_id`; admins and coordinators also `unlinked=true` (no account linked yet). Returns `[{id, name, department_id}]` by name; admins and coordinators (who link accounts on the users screen) also get `user_id` (`null` until an account is linked) *(PHP backend only)* |

Room object: `{id, name, capacity, building, room_type, department_id}`. `capacity` is `null` when unknown (rooms created by a timetable import); the makeup solver never uses such a room. Course object: `{id, code, title, credit_hours, department_id}`. A room's `department_id` is the department the room belongs to, or `null` for a **shared** room (only admins change shared rooms; every department may use them). A room created by a timetable import belongs to the importing department; an admin makes it shared if others use it too.

**Department lists from a file.** Of the first 10 rows, the one with the needed column names that names the most columns is the header (so a title row like "Faculty" is not taken for it); columns may be in any order, others are ignored, and a later sheet or PDF page without a header uses the previous one. Recognised headers (any case):

| `kind` | Columns (needed in **bold**) | Matched by |
| --- | --- | --- |
| `teachers` | **name** (teacher, instructor, faculty), email | name, ignoring case: this department's record first, then one with no department (it joins this one); only a name that is on another department's list alone is refused. The timetable import matches teachers the same way, but does use another department's record (they teach its sections). `email` must be `name@numl.edu.pk`; it links the record to that teacher's account now if they have signed up, or when they do, if the account is a teacher, HOD or coordinator with no record yet and of the same department (signup links by the same rules; anything else a coordinator or admin links by hand) |
| `courses` | **code** (course code), **title** (course title, course name), credit hours (credits, cr), lab (yes/no) | code, in this department |
| `sections` | **section** (name, class), semester, students (student count, strength) | name, in this department |
| `rooms` | **room** (name, room no), capacity (seats), type (lecture/lab), building | name. Another department's room is refused; a shared room only an admin's upload gives to the department, and the report's `notes` says so for each one before anything is saved |

A row adds what is missing and updates what is there; an **empty cell never clears** a value. Rows with a problem are skipped and listed; the rest are saved together. Answer: `{kind, department_id, department_code, dry_run, sheets_read, sheets_skipped, rows_read, created, updated, unchanged, linked, issues: [{sheet, row, message, level}], notes: [text], preview: [first 25 rows as read]}`. `notes` are things to know before saving that skipped nothing (a shared room changing hands). A dry run gives exactly the counts saving would. Types are read by whole words: "Computer Lab 2" is a lab; "Lecture Hall", "Seminar Room" and "Auditorium" are lecture rooms; "Available" is not understood (an issue).

### Admin: the users screen *(PHP backend only)*

| Method | URL | Who | Notes |
| --- | --- | --- | --- |
| GET | `/api/admin/users` | admin, coordinator | query: `role`, `department_id`, `unlinked=true` (teachers and HODs with no teacher record: the ones to link; admins never have one), `search` (finds users whose name, login ID, email or roll number **contains** it, any case; spaces around it are ignored and a blank search is no search; `%`, `_` and `!` are plain characters; over 100 characters `422`. Case is folded for English letters everywhere; for Urdu or accented names it depends on the database (MySQL's collation folds them, SQLite does not). It scans the table, which is fine at a university's size; the page size still applies), `skip`, `limit` (`X-Total-Count`). Users by name: the user object plus `email`, `email_verified`, `is_active`, `roll_number`. A coordinator sees only the teachers, HOD and coordinator of their own department (the filters can only narrow that) |
| PUT | `/api/admin/users/{id}` | admin, coordinator | body: any of `{role, teacher_id, department_id, section_id, password, roll_number}`; only the fields sent change. `section_id` (admins, students only) moves a student to that section and its department, or `null` clears it. `password` is only for accounts with no email (they can't use forgot-password), never an admin's; their older tokens stop working. `roll_number` (students only) corrects it, or `null` frees it for its real owner. `role` is `teacher`, `hod` or `coordinator`, for a teacher, HOD or coordinator account only (students keep theirs; admins are never made or changed here); one HOD and one coordinator per department. `teacher_id` links the account to a teacher record (`null` unlinks), which fills `teacher_id` in `/api/auth/me`. **A coordinator** may send only `role` and `teacher_id`, for their own department's staff and teacher records (anything else `403`; another department's account `404`). **Handing over:** a coordinator who sets `role: "coordinator"` on someone becomes a `teacher` in the same step (call `/api/auth/me` again afterwards). `400` your own role, a student or admin account, `role: "admin"`, a HOD or coordinator left without a department (checked only when the request changes the role or the department, so an old HOD saved without one can still get a teacher record; an admin then gives them a department), a student's department that doesn't match their section's, unknown department or teacher, a password for an account with an email or for an admin, a roll number for a staff account or in the wrong shape, a section for a staff account or one that doesn't exist (`"Section not found"`); `404` user missing; `409` that teacher record or roll number belongs to another account, or the department already has a HOD / coordinator (`"SE already has a HOD (Ms. Sara Khan). Change them back to teacher first."`); `422` a password shorter than 8 characters, over 72 bytes or with a NUL byte |

## 7. Timetable (`timetable.py`)

| Method | URL | Who | Notes |
| --- | --- | --- | --- |
| GET | `/api/timetable` | any user | query: `section_id`, `teacher_id`, `room_id`, `course_id`, `department_id`, `day`, `skip`, `limit`. A student gets their own section's classes only (the other filters apply inside it): another section is `403`, no section gives `[]` |
| POST | `/api/timetable/import` | hod, coordinator (own department), admin | multipart form: `department_code` (SE/AI/CS/IT; `403` "You can only upload your own department's timetable"), `dry_run` (missing or blank means `true`), `replace` *(PHP only)*, `429` as for the department lists, `file` (.xlsx/.csv, max 10 MB; the PHP backend also takes .xls and .pdf) |
| POST | `/api/timetable` *(PHP only)* | hod, coordinator (own department), admin | add one class. body: `section_id`, `course_id`, `day_of_week`, `start_time`, `end_time` (all required; `"9:50"` or `"09:50:00"`), `teacher_id`, `room_id` (or `null`), `group_label` (max 20). `201` with the entry object. See *Changing one class* below |
| PUT | `/api/timetable/{id}` *(PHP only)* | same | change a class: any of the fields above; only the ones sent change. `200` with the entry object |
| DELETE | `/api/timetable/{id}` *(PHP only)* | same | remove a class, and the swap requests about it. `204` |

Entry object: `{id, section_id, course_id, teacher_id, room_id, day_of_week, start_time, end_time}`; the PHP backend adds `group_label` (`"Group A"` when a lab is split into groups, otherwise `null`).

Import response (`dry_run=true` saves nothing):

```json
{
  "dry_run": true,
  "sheets_read": ["BSSE-4A"], "sheets_skipped": ["Instructions"],
  "rows_parsed": 5, "rows_valid": 5,
  "issues": [{"sheet": "BSSE-4A", "row": 4, "message": "Could not read the time / start / end", "level": "error"}],
  "preview": [{"section": "BSSE-4A", "day": "Monday", "start_time": "08:30", "end_time": "10:00",
               "course_code": "SE301", "course_title": "Software Design", "teacher": "Dr. Ahmed Raza", "room": "R-12"}],
  "entries_created": 0, "entries_skipped_existing": 0, "sections_created": 0,
  "courses_created": 0, "teachers_created": 0, "rooms_created": [],
  "replace": false, "entries_to_remove": 0, "entries_removed": 0, "swaps_removed": 0,
  "sections_to_remove": [], "students_to_reassign": 0,
  "sections_removed": 0, "students_unassigned": 0, "makeups_removed": 0,
  "courses_removed": 0, "teachers_removed": 0, "rooms_removed": 0
}
```

`level: "error"` rows are skipped; `"warning"` rows are kept. *(PHP)* A Sunday row is an error (`"There are no classes on Sunday; row skipped"`). `rooms_created` lists rooms invented by the import: their capacity is **unknown (`null`)**, so set it with `PUT /api/rooms/{id}`. Re-importing the same file is safe (identical entries are skipped).

PDF (PHP backend): each page is one sheet. It must be a PDF saved from Excel or Word (a scanned picture is refused with 400). The section comes from a title above the table (`Section: BSSE-4A`, or a line that is just `BSSE-4A`); without one the classes go into section `Page N` and a warning says so. Always run with `dry_run=true` first and check `preview`.

**Replacing the department's timetable** *(PHP)*: `replace=true` (also `1`, `on`, `yes`) removes every class of the department's sections, and the swap requests about them, before the file is loaded, in the same transaction: a class that moved in the new version isn't left in its old slot too. If the load fails, nothing is removed. A file with no valid rows removes nothing. Other departments are never touched. The response adds `replace`, `entries_to_remove` (the dry run's count of classes that would go), `entries_removed` and `swaps_removed`. Without `replace` the import only adds, as before.

After the load, still in the same transaction, the department keeps only what the new file uses: **sections** with no class go (their students' `section_id` becomes `null`, so they pick their section again; their makeups and unfinished signups go too); **courses** go unless a class of any department, a makeup, an exam paper, a lecture material or a software tool uses them (archive uploads are never lost); **teachers** go unless a class, makeup or swap request uses them, or they are linked to an account or have an email; **rooms** go unless a class of any department or a makeup uses them (a shared room, with no department, always stays). The dry run adds `sections_to_remove` (names) and `students_to_reassign`; the save adds `sections_removed`, `students_unassigned`, `makeups_removed`, `courses_removed`, `teachers_removed` and `rooms_removed` (all `0` without `replace`).

**Changing one class** *(PHP)*: the Department Timetable page. Only the department's HOD or coordinator, or an admin, can change a class; moving one into another department's section needs that department too (`403` "You can only change your own department's timetable"). A save is checked against every class and scheduled makeup: a teacher, room or section in two places at once is `409` with the class in the way, e.g. `"Mr. Abbas Amir already teaches DLD for BSSE - B35 V-B-Mor on Tuesday 10:45-11:35."` (`" is already used by "` for a room, `" already has "` for a section, `" (a makeup class)"` after a makeup). Two groups of one section (different `group_label`) at once are not a clash. `422`: `"Section not found"`, `"Course not found"`, `"Teacher not found"`, `"Room not found"`, `"Unrecognised day: 'Funday'"`, `"There are no classes on Sunday"`, `"The end time must be after the start time, both within the day."`; `404` `"Class not found"`. The class's teacher (before and after) and the students of its section are notified (`schedule_changed`: "Class added to the timetable: …", "Timetable changed: … (was …)", "Class removed from the timetable: …"). There is one database, so the Archive's My Timetable shows the change at once.

## 8. Exam repository (`exams.py`)

*(PHP, decided 3 Dec)* Sections 8 to 11 are **the Archive's: students and admins only**. A teacher, HOD or coordinator gets `403 "You do not have permission for this action"` on every endpoint in them; their accounts are for the Timetable.

| Method | URL | Who | Notes |
| --- | --- | --- | --- |
| POST | `/api/exam-papers` | student, admin | multipart: `course_id`, `title`, `term`, `exam_type` (`quiz/midterm/final/sessional/other`), `year?`, `instructor_name?` (see the rule below), `file` (pdf/png/jpg/doc/docx, max 20 MB) |
| GET | `/api/exam-papers` | student, admin | query: `course_id`, `term`, `exam_type`, `year`, `q`, `skip`, `limit`; *(PHP)* `mine=true`, `status` (see below). Approved papers only by default |
| GET | `/api/exam-papers/{id}` | student, admin | |
| GET | `/api/exam-papers/{id}/download` | student, admin | returns the file as an attachment |
| DELETE | `/api/exam-papers/{id}` | uploader, admin *(PHP: no HOD since 1 Dec)* | 204. *(PHP)* A pending or rejected paper is a `404` for anyone who can't see it (section 8) |
| POST | `/api/exam-papers/{id}/approve` | admin *(PHP)* | optional body `{instructor_name?}` (max 100) to correct the name a student typed. Makes a pending or rejected paper public. `404` first, then `422`; `403` not an admin, `409` already approved |
| POST | `/api/exam-papers/{id}/reject` | admin *(PHP)* | body `{note?}` (max 300). `409` not pending: an approved paper can't be un-published with a reason, only deleted (on purpose: once public, people may have it already) |

Paper object: `{id, course_id, title, term, exam_type, year, instructor_name, original_filename, file_size, uploaded_by, created_at}`; *(PHP)* plus `status` (`pending/approved/rejected`), `review_note`, `reviewed_at`.

**`instructor_name` rule** (exam papers and lecture materials): an admin may name any instructor; a blank or missing name falls back to the admin's own name. *(PHP)* A student is never the instructor: the name they give is used, or none (lecture materials then answer `422`, because lectures are listed by instructor). An admin can correct a student's name when approving. (Before 3 Dec teachers uploaded too, always under their own name; `InstructorName` still has that rule for any other caller.)

**Student uploads and review** *(PHP backend only; exam papers and lecture materials)*:
- Students and admins upload (teachers don't upload here, decided 3 Dec). A **student's** upload starts as `status: "pending"`; an admin's is `approved` at once. Rows from before this feature are `approved`. Upload limit per account: 30 an hour for a student, 200 for an admin.
- **One reviewer decides:** an admin. (HODs reviewed their department's uploads until 1 Dec; the Archive is now run by the admins, and HOD is a Timetable role.) `approve` makes it public; `reject` keeps it hidden with an optional `note`. The uploader gets a notification (`upload_approved` / `upload_rejected`, the note included). The reviewers get `upload_pending` when something is waiting (if that fails, the upload still succeeds and the error is logged). Two reviewers deciding at once: the second gets `409`.
- **Who sees what:** lists and `by-course` show approved rows only. `?mine=true` lists your own uploads in every status (add `status=` to narrow it). `?status=pending` (or `rejected`) is the review queue, for admins; anyone else gets `403`. A pending or rejected item is a `404` for anyone except its uploader and its reviewers.
- **Uploads made before 3 Dec by teachers and HODs** stay public: they list and download like any other row, `uploaded_by` says who uploaded each one, and an admin can delete one on request. Their uploaders can no longer open the Archive, and their old `upload_*` notifications are removed (migration `2026_12_03_000003`).
- **File types for reviewed uploaders:** `.pdf .png .jpg .jpeg .docx` for papers, plus `.pptx` for lectures. Old `.doc` / `.ppt` (can carry macros), `.zip` and `.txt` are admin-only, since a reviewer has to download every file.

**Upload checks** (exam papers and lecture materials): the extension must be allowed (`400 File type .xyz not allowed`), the file must not be empty (`400 Uploaded file is empty`) or over the size limit (`413`), and the file's real content must match its extension, so a text file renamed `.pdf` is refused with `400 File content does not look like a real .pdf file`. A `.txt` file is accepted if it has no NUL bytes, or if it starts with a UTF-16 BOM. Downloads are always sent as attachments, never shown in the page.

## 9. Lecture material archive (`materials.py`)

| Method | URL | Who | Notes |
| --- | --- | --- | --- |
| POST | `/api/lecture-materials` | student, admin | multipart: `course_id`, `title`, `material_type` (`notes/slides/assignment/other`), `instructor_name?` (see the rule below), `term?`, `description?`, `file` (pdf/ppt/pptx/doc/docx/txt/zip/png/jpg) |
| GET | `/api/lecture-materials` | student, admin | query: `course_id`, `instructor_name`, `material_type`, `term`, `q`, `skip`, `limit`; *(PHP)* `mine=true`, `status` (section 8). Approved materials only by default |
| GET | `/api/lecture-materials/by-course/{course_id}` | student, admin | `{course_id, course_code, course_title, instructors: [{instructor_name, materials: [...]}]}` |
| GET | `/api/lecture-materials/{id}` | student, admin | |
| GET | `/api/lecture-materials/{id}/download` | student, admin | returns the file as an attachment |
| DELETE | `/api/lecture-materials/{id}` | uploader, admin *(PHP: no HOD since 1 Dec)* | 204. *(PHP)* `404` for a hidden one, as for exam papers |
| POST | `/api/lecture-materials/{id}/approve` | admin *(PHP)* | as for exam papers |
| POST | `/api/lecture-materials/{id}/reject` | admin *(PHP)* | body `{note?}`, as for exam papers |

## 10. GPA / CGPA (`gpa.py`)

*(PHP)* **Students and admins only, on purpose:** the GPA calculator is part of the Archive, so a teacher, HOD or coordinator gets `403`, even one who also studies (decided 3 Dec, #140). Staff who study need a student account.

| Method | URL | Who | Notes |
| --- | --- | --- | --- |
| GET | `/api/gpa/grade-scale` | student, admin | `{grade_points: {"A+": 4.0, "A": 4.0, "B+": 3.5, "B": 3.0, "C+": 2.5, "C": 2.0, "D+": 1.5, "D": 1.0, "F": 0.0}, excluded_grades: ["AUD", "I", "NC", "P", "W"]}`. *(PHP, 3 Dec)* NUML's scale (Fall 2021 onwards), the lower end of each range, as on the Archive's GPA page; any other grade (A-, B- ...) is a `422` whose message lists the allowed grades in scale order (A+ down to F, then W, I, P, NC, AUD). Students admitted before Fall 2021 were graded on an older NUML scale that the Archive does not have: their GPA here can differ from their transcript. Saved records with an old-scale grade were moved to the NUML grade whose range holds their points (A- to B+, B- to C+, C- to D+; migration `2026_12_04_000002`), so such a student's GPA can be a little lower than before |
| POST | `/api/gpa/calculate` | student, admin | nothing is saved (see below) |
| GET | `/api/gpa/records` | student, admin (own records) | the logged-in student's saved grades |
| POST | `/api/gpa/records` | student, admin (own records) | body `{term, course_code, course_title?, credit_hours, grade}`; 409 if that course is already saved for that term |
| DELETE | `/api/gpa/records/{id}` | student, admin (own records) | 404 if it is not yours |
| GET | `/api/gpa/summary` | student, admin (own records) | query `repeat_policy` (`all/latest/best`); same shape as the calculate response |

`POST /api/gpa/calculate` request:

```json
{
  "terms": [
    {"term": "Fall 2025", "courses": [{"credit_hours": 3, "grade": "A", "course_code": "CS101"},
                                      {"credit_hours": 3, "grade": "B+"}]}
  ],
  "previous_cgpa": 3.0, "previous_credit_hours": 60,
  "repeat_policy": "all"
}
```

`previous_*` are optional but must be sent together. Response:

```json
{"cgpa": 3.5, "total_credit_hours": 6, "total_quality_points": 21.0,
 "terms": [{"term": "Fall 2025", "gpa": 3.5, "credit_hours": 6, "quality_points": 21.0}]}
```

`gpa`/`cgpa` is `null` when no course counts (all withdrawn/incomplete).

## 11. Software directory (`software.py`)

| Method | URL | Who | Notes |
| --- | --- | --- | --- |
| GET | `/api/software-resources` | student, admin | query: `course_id`, `category` (the whole category, any case), `q` (contained in the name, description or *(PHP)* courses, any case), `skip`, `limit`; `%` and `_` are plain characters in both. Each item has every field below, `courses` and `platforms` included (`null` when not set) |
| GET | `/api/software-resources/{id}` | student, admin | |
| POST | `/api/software-resources` | admin | `{name, category?, description?, download_url (http/https), instructions?, course_id?, courses?, platforms?}`. *(PHP)* `instructions`: one step per line. `courses`: the course names that use it, comma-separated (max 500). `platforms`: `"Windows, macOS, Linux"` (max 100). Both are saved tidied: `"A,B"` and `" A , B ,"` become `"A, B"`; nothing but commas and spaces becomes `null`. They are names, not course ids, so renaming a course doesn't change them; the Archive page filters by a whole name after splitting on commas |
| PUT | `/api/software-resources/{id}` | admin | any subset; `null` clears an optional field (`category`, `description`, `instructions`, `courses`, `platforms`) |
| DELETE | `/api/software-resources/{id}` | admin | 204 |

## 12. Event calendar (`events.py`)

| Method | URL | Who | Notes |
| --- | --- | --- | --- |
| GET | `/api/events` | any user | query: `month` (`2026-10`), or `from_date`/`to_date`, plus `event_type`, `department_id` (also returns university-wide events) |
| GET | `/api/events/{id}` | any user | |
| POST | `/api/events` | hod, coordinator, admin | `{title, event_type (deadline/event/holiday/department), description?, start_date, end_date?, location?, department_id?}`. A HOD or coordinator only for their own `department_id`; university-wide events (no department) are admins only: `403` "You can only manage your own department's events" |
| PUT | `/api/events/{id}` | hod, coordinator, admin | any subset; the same department rule, for the event as it is and as it would be |
| DELETE | `/api/events/{id}` | hod, coordinator, admin | 204; the same department rule |

An event that starts before the month but runs into it is included in that month.
