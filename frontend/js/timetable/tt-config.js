
/* ==========================================================================
   tt-config.js - The ONE place that decides mock data vs the real backend.

   API_BASE
     ""                      -> MOCK MODE. Requests are answered by tt-mock.js
                                from the JSON files in frontend/mock/db/.
     "http://localhost:8000" -> REAL MODE. Every request goes to the backend
                                with "Authorization: Bearer <token>".
   Signup and forgot password need the real backend (they send an email).

   The Timetable is for STAFF: teachers, HODs, coordinators and admins. A
   teacher signs up here with their NUML email (signup.html). A student who
   logs in here is handed to the Archive's My Timetable with the same login.

   ========================================================================== */

window.TT_CONFIG = Object.freeze({
    API_BASE: "https://numl-timetable-api.onrender.com",

    // Separate from the Archive's "numlUser" key so the two sessions never mix.
    // Only the token is stored. The profile is re-read from /api/auth/me on
    // every page load, so the browser never holds a role it could edit.
    TOKEN_KEY: "ttAuthToken",
    // set by a login, read once by tt-bell.js: show the unread notifications (R47)
    LOGIN_NOTICE_KEY: "ttShowUnreadAfterLogin",

    MIN_PASSWORD: 8,
    MAX_PASSWORD: 72,   // bytes: bcrypt's limit, which the backend enforces
    POLL_MS: 15000,
    TERM: "Fall 2026",

    // The hours the university works, 08:00 to 19:10 (morning and afternoon
    // shifts). Empty Rooms only offers times inside them. "HH:MM", 24-hour.
    // Change them here, nowhere else.
    // Keep in step with the backend: it works out shift hours from the timetable
    // (MakeupSolver::shiftHours), not from this value. If the server's working
    // time changes, change this too, or the page and the server will disagree.
    WORKING_HOURS: Object.freeze({ start: "08:00", end: "19:10" }),

    // The largest room and section: 60 seats, 60 students. Keep in step with the
    // backend (App\Support\Limits::MAX_SEATS), which refuses more.
    MAX_SEATS: 60,

    // Teachers sign up with name@<this> (backend signup.staff_domains).
    STAFF_EMAIL_DOMAIN: "numl.edu.pk",

    // Signup and forgot password: the backend's EmailCodes rules (the backend checks them again).
    AUTH: Object.freeze({
        CODE_LENGTH: 6,
        RESEND_SECONDS: 60,
        // The exact detail of a 5-wrong-codes lock (EmailCodes::TOO_MANY); the
        // per-address limit says "Too Many Attempts." and is not a lock.
        LOCK_DETAIL: "Too many attempts. Try again later."
    }),

    // File names of the timetable pages.
    PAGES: Object.freeze({
        archive: "../index.html",
        // A student's timetable lives in the Archive (same login, no second one).
        archiveTimetable: "../my-timetable.html",
        login: "timetable-login.html",
        signup: "signup.html",
        forgot: "forgot-password.html",
        timetable: "timetable.html",
        swaps: "swaps.html",
        exemptions: "teacher-exemptions.html",
        approvals: "swap-approvals.html",
        makeup: "makeup.html",
        department: "department.html",
        deptTimetable: "dept-timetable.html",
        emptyRooms: "empty-rooms.html",
        coordinators: "coordinator-management.html",
        review: "timetable-review.html",
        admin: "admin.html",
        profile: "teacher-profile.html",
        users: "admin-users.html"
    }),

    // Where each role lands after login. No student: they go to the Archive.
    START_PAGE: Object.freeze({
        teacher: "timetable.html",
        // R29-R31 (web_hod.docx, image 6): the HOD's dashboard is their own week with the counts
        hod: "timetable.html",
        coordinator: "department.html",
        admin: "admin.html"
    })
});
