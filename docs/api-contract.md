# API contract

The single source of truth for every endpoint. If code and this file disagree, that is a bug: fix one of them in the same PR.
FastAPI's live docs at `/docs` can be used to check it.

**Pending tags.** Something marked *(pending BE-xx)* or *(lands with BE-xx)* is decided but not in `main` yet, so the code differs from this file until that PR merges. The PR that delivers it removes the tag.

## Rules for everyone

- **URLs:** every endpoint is `{API_BASE}/api/...`. Bodies are JSON, except file uploads (multipart). In the frontend, `API_BASE = null` switches to the mock files.
- **Tokens** expire after 60 minutes (`ACCESS_TOKEN_EXPIRE_MINUTES`). There is no refresh token: on any `401` the frontend sends the user back to the login page.
- **Auth:** every endpoint except `POST /api/auth/login`, `POST /api/auth/activate`, the signup and forgot-password endpoints (section 2) and `GET /api/health` needs `Authorization: Bearer <JWT>`. Roles (lowercase): `student`, `teacher`, `hod`, `coordinator`, `admin`. The role always comes from the database, never from the request.
- **Who runs what** (decided 3 Dec): `admin` is the project team (accounts made by the `admin:create` command, never through the API): every department. Each department has **one `coordinator`** (its Timetable admin: users, HOD, timetable, swaps, makeups, events) and **one `hod`**; both are promoted teachers and work only on their own department. Below, "hod, coordinator" on a department's data means *of that department*.
- **The HOD reviews, and writes no department data** (web_hod.docx, 18 Dec, Q7): no timetable changes or uploads, no department lists, rooms, sections or events, no makeups for other teachers and no swap decisions. Every such write route answers a HOD `403 {"detail": "You do not have permission for this action"}` (`Roles::ADMINS` is coordinator and admin only). The HOD still reads everything other staff read.
- **Roles in a department** (web_hod.docx R23-R28, Q1, Q8, 18 Dec): the department's **HOD** appoints and removes its one coordinator (teacher ↔ coordinator, nothing else). A **coordinator changes no role**: not the HOD's, and they can't hand their own role over (until 18 Dec they could do both, review of #136). HODs are set by an admin only. A coordinator links only teacher records **of their own department**: a teacher record with no department is `403` "That teacher record belongs to another department" for them; an admin gives it a department or links it.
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

Students on the roster activate their account with `/activate`, and an admin creates staff accounts with `POST /api/auth/users`. The PHP backend also has self-signup (below): students on the student pages (`html/signup.html`), teachers on the Timetable's (since 3 Dec; between 30 Nov and 3 Dec it was students only). HODs, coordinators and admins never sign up themselves.

### Signup and forgot password *(PHP backend only; all public)*

The email decides the role; a `role` in the body is ignored. Emails are trimmed and lowercased. Students sign up on the student pages, teachers on the Timetable's (decided 3 Dec); the endpoints are the same.

- **Student:** `numl-f24-26789@numls.edu.pk`, or `numl-isb-f25-23367@numlit.edu.pk` (campus code, then the term). They log in with the part before `@` or the full email.
- **Teacher:** `name@numl.edu.pk` (`signup.staff_domains`, env `SIGNUP_STAFF_DOMAINS`, default `numl.edu.pk`). Body `{email, name, password, department_id}`; it makes a `teacher` with no approval step, who logs in with the full email. **Assumption:** only staff have `@numl.edu.pk` inboxes (students get `@numls.edu.pk` or `@numlit.edu.pk`). Not yet checked with the university IT office whether assistants, visiting staff or alumni keep one; if they do, they can sign up as teachers too. Such a teacher sees only what any teacher sees. A coordinator or admin links them to their teacher record (`PUT /api/admin/users/{id}`), unless the department's teachers list already has that email. `SIGNUP_STAFF_DOMAINS=` (empty) closes teacher signup: such an email then gets `400` "Signup is for students…". A variable that is set but empty counts as set (Laravel's `env()` ignores the default then), so for the default the variable must not exist on Render at all.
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

The flow (web_hod.docx R33-R36, R45, R52; Q4, Q6, Q9, 18 Dec): anyone who teaches asks to swap one of their classes with another class; **the other class's teacher accepts or declines first**; then the requester's department decides: its **coordinator**, or its **HOD** when the coordinator is part of the swap (requester or the other teacher), or an **admin** (always; and the only one left when both the HOD and the coordinator are part of it). Nobody decides a swap they are part of. If the other class's teacher has no account, there is nobody to accept: it goes straight to the decider (Q4a). A decline ends the request (Q4b); the decider may reject before the other teacher has answered (Q4c). Students are not told about requests, only about an approved swap (Q9).

| Method | URL | Who | Notes |
| --- | --- | --- | --- |
| POST | `/api/swap-requests` | teacher, hod, coordinator (who teaches the class) | body `{entry_id, target_entry_id, reason?}`. `201` returns the swap plus `warnings: [{type, entry_id, detail, severity}]` (soft conflicts do not block). The other class's teacher is told (`swap_requested`: "Dr. Ahmed Raza wants to swap their SE311 class on Friday 08:30-10:00 with your …"). `400` same class twice, both classes are the same course for the same section, or *(PHP)* both are already on the same day and times (`"Both classes are already on the same day and time; swapping them changes nothing"`), `403` "You can only request swaps for your own classes", `404` entry missing, `409` hard clash (with `conflicts`) or a pending swap already exists |
| GET | `/api/swap-requests` | teacher, hod, coordinator, admin | query `scope`: `mine` (the requests you made), `to_me` (requests about a class you teach, to accept or decline), `to_decide` (pending requests you may decide, as above). No `scope`: `mine` for a teacher, `to_decide` for the others; a teacher's `to_decide` is `[]` |
| POST | `/api/swap-requests/{id}/accept` | teacher, hod, coordinator (the other class's teacher) | the swap then waits for the decider; the requester is told (`swap_requested`: "… accepted your swap request #12. It now waits for the coordinator's approval."). `403` "Only the teacher of the other class can accept or decline this swap", `409` already accepted ("You have already accepted this swap") or no longer pending |
| POST | `/api/swap-requests/{id}/decline` | same | optional body `{note?}`. Ends the request (`status` `rejected`, `stage` `declined`); the requester is told with the note. Same `403`/`409` |
| POST | `/api/swap-requests/{id}/approve` | coordinator, hod, admin (who may decide this one, as above) | optional body `{note?}`. Exchanges the times. `403` "You may not decide this swap request", `404`, `409` the other teacher has not accepted yet ("Mr. Bilal Ahmed has not accepted this swap yet"), already decided, or a hard clash now |
| POST | `/api/swap-requests/{id}/reject` | same | body `{note}` (required, not blank). Same errors as approve, except the acceptance (a decider may reject before it). The two teachers are told, not the students |
| POST | `/api/swap-requests/{id}/cancel` | teacher, hod, coordinator (the requester) | `403` not the requester, `409` already decided |

Swap object: `{id, requester_teacher_id, entry_id, target_entry_id, status (pending/approved/rejected/cancelled), reason, decided_by, decided_at, decision_note, target_accepted_at, target_declined_at, stage, decider, created_at}`. `stage` is what it waits for or how it ended: `awaiting_teacher`, `awaiting_approval`, `approved`, `rejected`, `declined` (by the other teacher), `cancelled`. `decider` is who in the department decides it: `coordinator`, `hod` (the coordinator is part of it) or `admin` (the HOD and the coordinator both are). An approved swap exchanges the day and times of the two entries; each keeps its own teacher, section and room.

## 4. Makeup classes (`makeup.py`)

| Method | URL | Who | Notes |
| --- | --- | --- | --- |
| POST | `/api/makeup/find-slots` | teacher, hod, coordinator, admin | body `{section_id, teacher_id, course_id, duration_minutes? (30-240, default 60), preferred_room_id?, days?, term?}`. Returns `[{day_of_week, start_time, end_time, recommended_room, fallback_rooms, soft_warnings}]`; room object `{room_id, room_name, capacity, room_type, building, is_preferred}`. `403` not allowed to act for this teacher (see below), `422` bad day (*(PHP)* Saturday or Sunday: `"Makeup classes are held Monday to Friday, not on Saturday"`) or unknown section/teacher/course, and *(PHP)* when no room can be chosen at all: the section has no student count (`"BSSE - B34 VI-A-Mor has no student count yet, so no room can be checked for size. ..."`), no room of the right kind (lab or lecture), none of them has a capacity, or none is big enough. An empty list means rooms exist but every time is taken. *(PHP)* Times follow the section's shift, read from the timetable: the department's sections with the same shift in their name (`Mor`, `Eve`, or none) whose classes overlap the section's own hours. A slot starts at one of their class start times and ends by their latest end (a morning section never gets 13:30). With no classes to read from, the fixed times 08:00-15:00, closing 16:30, are used |
| POST | `/api/makeup` | teacher, hod, coordinator, admin | body `{course_id, section_id, teacher_id, room_id, day_of_week, start_time, end_time, class_date?, reason?, term?}`. `201` returns the makeup: `status` `requested` for your own makeup (everyone's, the HOD's and the coordinator's too, Q6, Q11), `scheduled` when a coordinator books for another teacher of their department or an admin books. A request holds no room until it is approved, and is checked for clashes again then. `403` not allowed to book for this teacher, `404` something not found, `409` room too small or capacity unknown, wrong room type (a lab course needs a lab room, a lecture course cannot use a lab), a room of another department (a section uses its own department's rooms and the shared ones), a clash, or the room was booked by someone else a moment ago, `422` end before start, bad day (*(PHP)* makeups are Monday to Friday only), or a `class_date` that isn't on `day_of_week` |
| GET | `/api/makeup/requests` | teacher, hod, coordinator, admin | query `scope`: `mine` (default: the makeups of your classes, any status) or `to_decide` (`requested` ones you may decide; a teacher's is `[]`) |
| POST | `/api/makeup/{id}/approve` | coordinator, hod, admin (who may decide it) | the request becomes `scheduled`; the teacher and the section's students are told (`makeup_added`). Decided by the teacher's department: its coordinator, or its HOD when the teacher is the coordinator (Q6); an admin any; never the teacher themselves. `403` "You may not decide this makeup request", `404` "Makeup request not found", `409` "Makeup request is already scheduled" (or rejected, cancelled), a clash now, or the room was just booked |
| POST | `/api/makeup/{id}/reject` | same | body `{note}` (required: `422` "Write a note explaining the rejection"). `rejected`; the teacher is told why (`makeup_rejected`). Same `403`/`404`/`409` |
| POST | `/api/makeup/{id}/cancel` | teacher, hod, coordinator (the makeup's teacher) | withdraw a request while it is `requested`. `403` "Only the teacher can cancel this makeup request", `409` already decided |
| GET | `/api/makeup` | any user | query: `section_id`, `teacher_id`. Only `scheduled` ones. A student gets their own section's only: no `section_id` means theirs, another section is `403` "Students can only see their own section's classes", and a student with no section gets `[]` |

Who may act for which teacher: a teacher or HOD only for their own `Teacher` record (a HOD for anyone else is `403` "You can only book makeup classes for yourself"), a coordinator for any teacher in their own department, an admin for anyone.

Makeup object: `{id, course_id, section_id, teacher_id, room_id, class_date, day_of_week, start_time, end_time, reason, status (requested/scheduled/rejected/cancelled), decided_by, decided_at, decision_note}`.

### Class change requests *(PHP backend only)*

A teacher asks to move one of their classes to any day and time that suits them, for the whole timetable. The section's department's coordinator (or an admin) accepts, which moves the class at once, or rejects with a note. The HOD does not decide these. The URL says "exemption" because the feature began as a one-date exemption.

| Method | URL | Who | Notes |
| --- | --- | --- | --- |
| GET | `/api/teacher-exemption-requests` | teacher (their own), hod, coordinator (their department's), admin (all) | newest first, decided ones included |
| POST | `/api/teacher-exemption-requests` | teacher (who teaches the class) | body `{timetable_entry_id, suggested_day, suggested_start, suggested_end, reason (5-2000)}`. `201`. Clashes are **not** checked or mentioned: the coordinator handles them. `403` not your class, `409` a request for this class is already waiting, `422` a weekend, outside 08:00-19:10, the end not after the start, or the time the class already has |
| POST | `/api/teacher-exemption-requests/{id}/approve` | coordinator (own department), admin | optional body `{decision_note?, room_id?}`. Moves the class, to `room_id` if given. The teacher, the section's students and the department's HOD are told (`schedule_changed`). `409` the teacher or section is busy then, the room is taken (send a `room_id` from `review.free_rooms`), that room is not free or does not fit, already decided, the class has another teacher now, or an old one-date request. An open timetable draft of the department goes out of date, as with an approved swap |
| POST | `/api/teacher-exemption-requests/{id}/reject` | same | body `{decision_note}` (required: `422` "Write a note explaining the rejection"). Only the teacher is told, with the note (`class_change_rejected`) |

Request object: `{id, teacher_id, teacher, timetable_entry_id, course_code, section, room, from_day, from_start, from_end, suggested_day, suggested_start, suggested_end, class_date, reason, status (pending/approved/rejected), decision_by, decision_note, decided_at, created_at, review}`. `from_*` is where the class is now while pending, and where it was once decided. `class_date` is set (and `suggested_*` null) only on requests made with the old one-date form; they can only be rejected. `review` is `null` except on a pending request for someone who may decide it: `{clash, room_clash, free_rooms: [{id, name, capacity}], open_draft_id}`. `clash` (teacher or section busy) can't be accepted; `room_clash` needs another room.

## 5. Notifications (`notifications.py`)

Every call only sees the logged-in user's own notifications.

**The HOD is told only what was done** (web_hod.docx R41-R44): when a swap is approved (`swap_approved`: "Dr. Ahmed Raza swapped a class with Ms. Sara Khan: SE311, Friday 08:30-10:00 and …"; the HODs of both classes' departments, once each) and when a makeup is scheduled (`makeup_added`: "Dr. Ahmed Raza has a makeup class: …"; the section's department's HOD), and when a class moves at its teacher's request (`schedule_changed`). Never for a request, an acceptance, a decline, a rejection, a cancellation or a refused approval. A HOD who is one of the teachers gets the teachers' message only. The frontend shows the unread ones in a popup after each staff login (Q12); nothing is marked read by it.

| Method | URL | Who | Notes |
| --- | --- | --- | --- |
| GET | `/api/notifications` | any user | query: `unread_only` (default false), `limit` (1-200, default 50) |
| GET | `/api/notifications/unread-count` | any user | `{count}` |
| PATCH | `/api/notifications/{id}/read` | any user | `404` if missing or not yours |
| POST | `/api/notifications/read-all` | any user | `{updated}` |

Notification object: `{id, type (schedule_changed/swap_requested/swap_approved/swap_rejected/makeup_added/makeup_rejected/timetable_submitted/timetable_approved/timetable_rejected/class_change_rejected), message, related_id, is_read, created_at}`. For the `timetable_*` types `related_id` is the draft's id.

## 6. Rooms and reference data (`rooms.py`)

| Method | URL | Who | Notes |
| --- | --- | --- | --- |
| GET | `/api/rooms` | any user | query: `min_capacity`, `building`, `search`, `department_id` (that department's rooms and the shared ones), `skip`, `limit` |
| GET | `/api/rooms/empty` | any user | query: `day` and/or *(PHP)* `date` (`YYYY-MM-DD`; one of them required, and they must agree: `422` "2026-12-16 is a Wednesday, not a Thursday"), `start`, `end` (required), `min_capacity`, `department_id` (as above). *(PHP)* `start`/`end` are 24-hour `HH:MM` (`07:00` is morning; `7:00` works too; seconds are dropped; `23:59`, not `24:00`, for the end of the day); `7pm` or `7:00 PM` are `422` (the old 12-hour reading made `07:00` mean 7 PM). Rooms with no class overlapping `[start, end)`: no timetable entry that weekday and, *(PHP)* no scheduled makeup class at that time, counting an undated makeup every week and a dated one only on its date. Without `date`, the date is the next such weekday from today (Pakistan time; today counts), so a makeup booked for a later week doesn't hide a room that is free now. Smallest first, rooms with unknown capacity last |
| GET | `/api/rooms/{id}` | any user | 404 if missing |
| POST | `/api/rooms` | admin | body `{name, capacity (1-60: the largest room), building?, room_type? (lecture/lab), department_id?}`. Left out, `department_id` is shared (`null`). A HOD or coordinator gets `403`: their rooms come from a rooms or timetable upload. `400` unknown department, `409` if name exists |
| PUT | `/api/rooms/{id}` | coordinator, admin | any subset of the body above. A coordinator for their own department's rooms, and the seats, type and building of a shared room (not who it belongs to). A HOD gets `403` |
| POST | `/api/departments/{id}/import/{kind}` | coordinator (of that department), admin | *(PHP backend only)* A department's list from a file; `kind` is `teachers`, `courses`, `sections` or `rooms`. Multipart form: `file` (.xlsx/.xls/.csv/.pdf, max 10 MB), `dry_run` (missing or blank means `true`: only the report; saving needs `false`). See below. `400` a file that can't be read (our readers say why, e.g. a scanned PDF; other errors get one plain message, the details are only logged), `403` another department, `404` unknown department or kind, `422` more than 2000 rows, `429` more than 60 imports an hour per account (shared with the timetable import; a check and a save count as two) |
| GET | `/api/departments` | any user | `[{id, name, code}]` |
| GET | `/api/courses` | any user | query: `department_id`, `search`, `skip`, `limit` |
| GET | `/api/sections` | any user | query: `department_id`. Returns `[{id, name, department_id, student_count}]` by name. Lets the frontend offer "pick a section" and show section names *(PHP backend only)* |
| PUT | `/api/sections/{id}` | coordinator (own department), admin | body `{student_count}` (1-60: the largest section). Makeup classes pick rooms by it; a section made by a timetable upload has none. Returns `{id, name, department_id, student_count}`. `403` "You can only change your own department's sections", `404` "Section not found", `422` *(PHP backend only)* |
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
| GET | `/api/admin/users` | admin, coordinator, hod | query: `role`, `department_id`, `unlinked=true` (teachers and HODs with no teacher record: the ones to link; admins never have one), `search` (finds users whose name, login ID, email or roll number **contains** it, any case; spaces around it are ignored and a blank search is no search; `%`, `_` and `!` are plain characters; over 100 characters `422`. Case is folded for English letters everywhere; for Urdu or accented names it depends on the database (MySQL's collation folds them, SQLite does not). It scans the table, which is fine at a university's size; the page size still applies), `skip`, `limit` (`X-Total-Count`). Users by name: the user object plus `email`, `email_verified`, `is_active`, `roll_number`. A coordinator sees only the teachers, HOD and coordinator of their own department; a HOD only its teachers and coordinator (the filters can only narrow that) |
| PUT | `/api/admin/users/{id}` | admin, coordinator, hod | body: any of `{role, teacher_id, department_id, section_id, password, roll_number}`; only the fields sent change. `section_id` (admins, students only) moves a student to that section and its department, or `null` clears it. `password` is only for accounts with no email (they can't use forgot-password), never an admin's; their older tokens stop working. `roll_number` (students only) corrects it, or `null` frees it for its real owner. `role` is `teacher`, `hod` or `coordinator`, for a teacher, HOD or coordinator account only (students keep theirs; admins are never made or changed here); one HOD and one coordinator per department. `teacher_id` links the account to a teacher record (`null` unlinks), which fills `teacher_id` in `/api/auth/me`. **A coordinator** may send only `name` and `teacher_id`, for their own department's staff and teacher records (anything else `403` "A coordinator can change only name and teacher_id"; another department's account `404`). **A HOD** may send only `role`, `teacher` ↔ `coordinator`, for their own department's teachers and coordinator (another field `403` "A HOD can change only role"; any other role change `403` "A HOD can only make a teacher coordinator, or a coordinator teacher"; anyone else `404`). The account's next request already has the new role: the role is read from the database, so the same token works (call `/api/auth/me` again). `400` your own role, a student or admin account, `role: "admin"`, a HOD or coordinator left without a department (checked only when the request changes the role or the department, so an old HOD saved without one can still get a teacher record; an admin then gives them a department), a student's department that doesn't match their section's, unknown department or teacher, a password for an account with an email or for an admin, a roll number for a staff account or in the wrong shape, a section for a staff account or one that doesn't exist (`"Section not found"`); `404` user missing; `409` that teacher record or roll number belongs to another account, or the department already has a HOD / coordinator (`"SE already has a HOD (Ms. Sara Khan). Change them back to teacher first."`); `422` a password shorter than 8 characters, over 72 bytes or with a NUL byte |

## 7. Timetable (`timetable.py`)

| Method | URL | Who | Notes |
| --- | --- | --- | --- |
| GET | `/api/timetable` | any user | query: `section_id`, `teacher_id`, `room_id`, `course_id`, `department_id`, `day`, `skip`, `limit`. A student gets their own section's classes only (the other filters apply inside it): another section is `403`, no section gives `[]` |
| POST | `/api/timetable/import` | coordinator (own department), admin | *(PHP)* An admin's save (`dry_run=false`) goes live; **a coordinator's goes into the department's open draft** (started if there is none; with `replace` the draft keeps only the file's classes and the clean-up below waits for the approval), and the response adds `draft_id`. Sections, courses, teachers and rooms the file names are still created at once; only the classes wait. `409` "This draft is waiting for the HOD's decision" while the draft is pending. multipart form: `department_code` (SE/AI/CS/IT; `403` "You can only upload your own department's timetable"), `dry_run` (missing or blank means `true`), `replace` *(PHP only)*, `429` as for the department lists, `file` (.xlsx/.csv, max 10 MB; the PHP backend also takes .xls and .pdf) |
| POST | `/api/timetable` *(PHP only)* | admin | add one class to the **live** timetable. A coordinator gets `403` "A coordinator's changes go to the department's draft, which the HOD approves" (use the draft's `entries`, below; R8, Q2, Q5). body: `section_id`, `course_id`, `day_of_week`, `start_time`, `end_time` (all required; `"9:50"` or `"09:50:00"`), `teacher_id`, `room_id` (or `null`), `group_label` (max 20). `201` with the entry object. See *Changing one class* below |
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

`level: "error"` rows are skipped; `"warning"` rows are kept. *(PHP)* A Saturday or Sunday row is an error (`"There are no classes on Saturday or Sunday; row skipped"`): classes are Monday to Friday. `rooms_created` lists rooms invented by the import: their capacity is **unknown (`null`)**, so set it with `PUT /api/rooms/{id}`. Re-importing the same file is safe (identical entries are skipped).

PDF (PHP backend): each page is one sheet. It must be a PDF saved from Excel or Word (a scanned picture is refused with 400). The section comes from a title above the table (`Section: BSSE-4A`, or a line that is just `BSSE-4A`); without one the classes go into section `Page N` and a warning says so. Always run with `dry_run=true` first and check `preview`.

**Replacing the department's timetable** *(PHP)*: `replace=true` (also `1`, `on`, `yes`) removes every class of the department's sections, and the swap requests about them, before the file is loaded, in the same transaction: a class that moved in the new version isn't left in its old slot too. If the load fails, nothing is removed. A file with no valid rows removes nothing. Other departments are never touched. The response adds `replace`, `entries_to_remove` (the dry run's count of classes that would go), `entries_removed` and `swaps_removed`. Without `replace` the import only adds, as before.

After the load, still in the same transaction, the department keeps only what the new file uses: **sections** with no class go (their students' `section_id` becomes `null`, so they pick their section again; their makeups and unfinished signups go too); **courses** go unless a class of any department or a makeup uses them; **teachers** go unless a class, makeup or swap request uses them, or they are linked to an account or have an email; **rooms** go unless a class of any department or a makeup uses them (a shared room, with no department, always stays). The dry run adds `sections_to_remove` (names) and `students_to_reassign`; the save adds `sections_removed`, `students_unassigned`, `makeups_removed`, `courses_removed`, `teachers_removed` and `rooms_removed` (all `0` without `replace`).

**Changing one class** *(PHP)*: the Department Timetable page. Only an admin changes a live class (a coordinator changes the draft's copy, with the same checks; never the HOD); moving one into another department's section needs that department too (`403` "You can only change your own department's timetable"). A save is checked against every class and scheduled makeup: a teacher, room or section in two places at once is `409` with the class in the way, e.g. `"Mr. Abbas Amir already teaches DLD for BSSE - B35 V-B-Mor on Tuesday 10:45-11:35."` (`" is already used by "` for a room, `" already has "` for a section, `" (a makeup class)"` after a makeup). Two groups of one section (different `group_label`) at once are not a clash. `422`: `"Section not found"`, `"Course not found"`, `"Teacher not found"`, `"Room not found"`, `"Unrecognised day: 'Funday'"`, `"There are no classes on Sunday"`, `"The end time must be after the start time, both within the day."`; `404` `"Class not found"`. The class's teacher (before and after) and the students of its section are notified (`schedule_changed`: "Class added to the timetable: …", "Timetable changed: … (was …)", "Class removed from the timetable: …"). There is one database, so the students' My Timetable shows the change at once.

### Timetable drafts *(PHP backend only)*

web_hod.docx R5, R8-R22, R49, R50; answers of 18 Dec Q2, Q3, Q5. Every change a coordinator makes to the timetable, an upload or one class by hand, goes into the department's **draft**: a copy of live taken when the draft starts. They send it to the department's HOD, who approves it (it becomes live) or rejects it with a note (the coordinator changes it and sends it again). Teachers and students never see a draft. One open draft (`draft`, `pending` or `rejected`) per department.

| Method | URL | Who | Notes |
| --- | --- | --- | --- |
| GET | `/api/timetable-drafts` | coordinator, hod, admin | query `status` (`draft`, `pending`, `rejected`, `approved`, `discarded`, or `open` for the first three), `department_id`. A coordinator or HOD gets their own department's only (another `department_id` is `403` "You can only see your own department's timetable drafts"). Newest first; draft objects without `entries` |
| GET | `/api/timetable-drafts/{id}` | same | the draft object plus `changes: {added, changed, removed}` (counts against live now) and `entries` (its classes). `403` another department's, `404` "Timetable draft not found" |
| POST | `/api/timetable-drafts` | coordinator, admin | body `{department_id}`: start a draft, copying live. `201` as GET one. `403` another department ("You can only change your own department's timetable"), `409` "SE already has an open timetable draft (#4). Finish or discard it first." |
| POST | `/api/timetable-drafts/{id}/entries` | coordinator, admin | add a class to the draft: the body and `422`s of `POST /api/timetable`. Checked against the draft's other classes, other departments' live classes and scheduled makeups (`409` naming the class in the way). `201` with a draft class. `403` a section of another department ("You can only change your own department's timetable"), `409` the draft is pending ("This draft is waiting for the HOD's decision") or already approved / discarded |
| PUT | `/api/timetable-drafts/{id}/entries/{entryId}` | coordinator, admin | change a draft class (any of the fields); the same checks. `404` "Class not found in this draft" |
| DELETE | `/api/timetable-drafts/{id}/entries/{entryId}` | coordinator, admin | remove a draft class. `204` |
| POST | `/api/timetable-drafts/{id}/submit` | coordinator, admin | `pending`; the department's HOD is told (`timetable_submitted`). `409` as for entries |
| POST | `/api/timetable-drafts/{id}/discard` | coordinator, admin | `discarded`, also while pending (withdraws it). `409` "This draft is already approved" (or discarded) |
| POST | `/api/timetable-drafts/{id}/approve` | hod (of that department), admin | makes the draft live in one transaction: changed classes keep their ids (and their swap requests), removed ones go with their swap requests, added ones are inserted; a replacing upload's clean-up runs. The coordinator who sent it is told (`timetable_approved`), and the teachers and students whose classes changed (`schedule_changed`). `403` "You can only decide your own department's timetable", `409` "This draft has not been submitted", "This draft is already approved" (rejected, discarded); `409` when live changed after the draft started (an approved swap or an admin's change: discard it and start again, Q3); `409 {"detail": {"message": "This timetable clashes with classes outside it", "conflicts": [{type, entry_id, detail, severity}]}}` when a class added or changed by hand now clashes with another department's class or a makeup (uploaded classes are not checked again, as an admin's upload isn't) |
| POST | `/api/timetable-drafts/{id}/reject` | same | body `{note}` (required, max 1000). `rejected`; the coordinator is told with the note (`timetable_rejected`) and may change it and submit again. Same `403`/`409` |

Draft object: `{id, department_id, department_code, status (draft/pending/rejected/approved/discarded), replaces, entry_count, created_by, created_at, submitted_by, submitted_by_name, submitted_at, decided_by, decided_by_name, decided_at, decision_note}`. Draft class: `{id, draft_id, source_entry_id (the live class it copies, or null for a new one), source (live/import/edit), term, section_id, course_id, teacher_id, room_id, day_of_week, start_time, end_time, group_label, elective_group}`.

## 8–11. The Archive (removed)

Exam papers, lecture materials, the GPA calculator and the software directory
are the NUML Archive's. They stay in the `timetable-automation` repository; this
repository is the Timetable only (split 14 Dec), and its database has no Archive
tables (migration `2026_12_14_000001_drop_archive_tables`).

## 12. Event calendar (`events.py`)

| Method | URL | Who | Notes |
| --- | --- | --- | --- |
| GET | `/api/events` | any user | query: `month` (`2026-10`), or `from_date`/`to_date`, plus `event_type`, `department_id` (also returns university-wide events) |
| GET | `/api/events/{id}` | any user | |
| POST | `/api/events` | coordinator, admin | `{title, event_type (deadline/event/holiday/department), description?, start_date, end_date?, location?, department_id?}`. A coordinator only for their own `department_id`; university-wide events (no department) are admins only: `403` "You can only manage your own department's events" |
| PUT | `/api/events/{id}` | coordinator, admin | any subset; the same department rule, for the event as it is and as it would be |
| DELETE | `/api/events/{id}` | coordinator, admin | 204; the same department rule |

An event that starts before the month but runs into it is included in that month.
