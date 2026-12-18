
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
    TOKEN_KEY: "ttAuthToken",

    MIN_PASSWORD: 8,
    MAX_PASSWORD: 72,
    POLL_MS: 15000,
    TERM: "Fall 2026",

    // Teachers sign up with name@<this>.
    STAFF_EMAIL_DOMAIN: "numl.edu.pk",

    // Signup and forgot password settings.
    AUTH: Object.freeze({
        CODE_LENGTH: 6,
        RESEND_SECONDS: 60,
        LOCK_DETAIL: "Too many attempts. Try again later."
    }),

    // File names of the timetable pages.
    PAGES: Object.freeze({
        archive: "../index.html",
        archiveTimetable: "../my-timetable.html",
        login: "timetable-login.html",
        signup: "signup.html",
        forgot: "forgot-password.html",
        timetable: "timetable.html",
        swaps: "swaps.html",
        approvals: "swap-approvals.html",
        makeup: "makeup.html",
        department: "department.html",
        deptTimetable: "dept-timetable.html",
        emptyRooms: "empty-rooms.html",
        admin: "admin.html"
    }),

    // Where each role lands after login.
    START_PAGE: Object.freeze({
        teacher: "timetable.html",
        hod: "swaps.html",
        coordinator: "department.html",
        admin: "admin.html"
    })
});
