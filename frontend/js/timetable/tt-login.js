/* ==========================================================================
   tt-login.js  -  timetable-login.html only.

   The Timetable is for STAFF (teachers, HODs, coordinators, admins). Login is
   by email or staff ID (backend field `identifier`). A student who logs in here
   is handed to the Archive's My Timetable with the same token, instead of being
   told to log in again there (TTApi.studentToArchive). Teachers sign up on
   signup.html with their NUML email; HOD and coordinator are given later (by
   the coordinator or an admin, see signup.html). The browser never decides
   whether a password is right: it sends both to POST /api/auth/login and
   believes the answer.
   The 8-character check below is only a hint so nobody waits for a server
   round trip on an obviously short password.
   ========================================================================== */
(function () {
  "use strict";

  const C = window.TT_CONFIG;
  const form = document.getElementById("ttLoginForm");
  const idInput = document.getElementById("identifier");
  const pwInput = document.getElementById("password");
  const btn = document.getElementById("ttLoginBtn");
  const msg = document.getElementById("ttLoginMsg");

  function show(text, isError) {
    msg.textContent = text;
    msg.className = isError ? "msg error" : "msg";
  }

  /* `me` is the login answer's `user` here and /api/auth/me's answer in
     tt-layout.js. Both are the backend's UserResource (same fields: role,
     section_id, teacher_id ...), so studentToArchive gets the same profile
     either way. Keep them the same if either endpoint changes. */
  function goToStart(me) {
    if (me.role === "student") {   // their week is the Archive's My Timetable
      window.TTApi.studentToArchive(me);
      return;
    }
    const role = me.role;
    const page = C.START_PAGE[role];
    if (!page) {
      show("Your account role (" + role + ") has no timetable page.", true);
      return;
    }
    window.location.replace(page);
  }

  // Tell the tester which mode is running, so a mock demo is never mistaken
  // for the real backend.
  if (window.TTApi.isMock) {
    document.getElementById("ttModeNote").textContent =
      "Demo mode: sample data, no real backend. See frontend/README.md for the demo accounts.";
  }

  /* No signup link while teacher signup is closed on the server (signup-options'
     staff_signup is false). Any failure leaves the link: signup.html says why. */
  if (!window.TTApi.isMock) {
    window.TTApi.request("GET", "/api/auth/signup-options", { redirectOn401: false, public: true })
      .then((options) => { if (options.staff_signup === false) document.getElementById("ttSignupLink").hidden = true; })
      .catch(() => {});
  }

  /* Already logged in? Ask the server, not localStorage. redirectOn401:false
     because we are already on the login page; a stale token is just removed. */
  if (window.TTApi.getToken()) {
    window.TTApi.request("GET", "/api/auth/me", { redirectOn401: false })
      .then((me) => goToStart(me))
      .catch((err) => {
        if (err.status === 401) window.TTApi.clearToken();
      });
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const identifier = idInput.value.trim();
    const password = pwInput.value;

    if (!identifier) {
      show("Enter your email or staff ID.", true);
      idInput.focus();
      return;
    }
    if (password.length < C.MIN_PASSWORD) {
      show("Password must be at least " + C.MIN_PASSWORD + " characters.", true);
      pwInput.focus();
      return;
    }

    btn.disabled = true;
    show("Logging in…", false);
    try {
      // redirectOn401:false - a wrong password is a 401 and must show a message here.
      // 60 s, not the usual 20: the free Render service sleeps after 15 idle
      // minutes, and the first request then takes about a minute to answer.
      const data = await window.TTApi.request("POST", "/api/auth/login", {
        body: { identifier, password },
        redirectOn401: false,
        timeoutMs: 60000
      });
      window.TTApi.setToken(data.token);   // the token only, never the user object
      window.TTApi.flagFreshLogin(data.user);
      goToStart(data.user);
    } catch (err) {
      // one message for every wrong login, so nobody can find out which accounts exist
      show(err.status === 401 ? "Wrong email/ID or password." : err.message, true);
      pwInput.value = "";
      pwInput.focus();
    } finally {
      btn.disabled = false;
    }
  });
})();
