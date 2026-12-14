/* ==========================================================================
   tt-auth.js  -  helpers for the Timetable's signup.html (teachers) and
   forgot-password.html (staff).
   Load order: tt-config.js, tt-mock.js, tt-api.js, tt-auth.js, then
   tt-signup.js or tt-forgot.js.

   From #86's tt-auth.js, without ?from=archive: students sign up and reset
   their password on the Archive's own pages.
   ========================================================================== */
(function () {
  "use strict";

  const C = window.TT_CONFIG;
  const A = C.AUTH;

  /* The backend's password rules: at least 8 characters (Laravel's min:8
     counts letters, so an emoji is one) and at most 72 BYTES, bcrypt's limit
     (backend MaxBytes). The two differ for anything but plain English: an Urdu
     letter is 2 bytes in UTF-8, an emoji 4. So the messages say which one. */
  function passwordError(pw, pw2) {
    if (Array.from(pw).length < C.MIN_PASSWORD) return "Password must be at least " + C.MIN_PASSWORD + " characters.";
    if (new TextEncoder().encode(pw).length > C.MAX_PASSWORD) {
      return "That password is too long. It can be up to " + C.MAX_PASSWORD + " bytes: an English letter, digit or " +
        "symbol is 1, an Urdu letter 2, an emoji 4.";
    }
    return pw === pw2 ? null : "The two passwords don't match.";
  }

  function show(node, text, isError) {
    node.textContent = text || "";
    node.className = isError ? "msg error" : "msg";
  }

  /* Disables the button and counts down; returns a function that stops it and
     puts the label back (it leaves disabled as it is). Counted from a deadline,
     not by ticks: browsers slow timers down in a background tab, which is
     exactly where people are while they fetch the code from their mail. */
  /* resendWait, isLockout and mockNotice have twins in the Archive's
     js/auth-steps.js (the two apps share no scripts). A fix to one belongs in
     the other too. */
  function resendWait(btn) {
    const deadline = Date.now() + A.RESEND_SECONDS * 1000;
    btn.disabled = true;
    function tick() {
      const left = Math.ceil((deadline - Date.now()) / 1000);
      if (left <= 0) {
        clearInterval(timer);
        btn.disabled = false;
        btn.textContent = "Resend code";
      } else {
        btn.textContent = "Resend code (" + left + "s)";
      }
    }
    const timer = setInterval(tick, 500);
    tick();
    return () => { clearInterval(timer); btn.textContent = "Resend code"; };
  }

  /* 5 wrong codes lock the email for an hour (backend EmailCodes): then the page
     closes the form instead of inviting more tries. Told apart from the
     per-address limit ("Too Many Attempts.", a minute) by the exact detail, which
     works even when a browser on another origin can't read Retry-After. */
  const LOCKED = "Too many wrong codes for this email, so it is locked for an hour. " +
    "Please try again later: a new code won't work before then.";
  function isLockout(err) {
    return Boolean(err) && err.status === 429 && err.detail === A.LOCK_DETAIL && err.retryAfter == null;
  }

  /* After a password reset: every old session ended on the server, so forget
     them here too, on both sides (one account, so the Archive's may be the same). */
  /* Forgets the Timetable session, and the Archive's only if it is the SAME
     session (the login hands over the exact token). On a shared computer the
     Archive may hold someone else's login, which this must not end
     (review of #135). */
  function loggedOut() {
    const token = window.TTApi.getToken();
    window.TTApi.clearToken();
    try {
      if (token && localStorage.getItem("numlToken") === token) {
        localStorage.removeItem("numlToken");
        localStorage.removeItem("numlUser");
      }
    } catch (e) { /* nothing stored then */ }
  }

  /* Mock mode has no email: the page says so and keeps its forms closed. */
  function mockNotice(noteId, forms) {
    if (!window.TTApi.isMock) return false;
    const note = document.getElementById(noteId);
    note.hidden = false;
    note.textContent = "Demo mode: this page needs the real backend, because it sends a code by email. " +
      "Set API_BASE in js/timetable/tt-config.js.";
    forms.forEach((f) => f.querySelectorAll("input, select, button").forEach((el) => { el.disabled = true; }));
    return true;
  }


  /* The same rule as the server (backend-php App\Rules\PersonName): two
     letters or more, in any script, and only letters, spaces and . ' -
     A teacher once signed up as "-1", and nobody could tell who it was. */
  const NAME_PATTERN = /^[\p{L}\p{M}][\p{L}\p{M} .'\-]*$/u;
  function nameError(name) {
    if (!name) return "Enter your full name.";
    if (!NAME_PATTERN.test(name) || (name.match(/\p{L}/gu) || []).length < 2) {
      return "Enter your full name: at least two letters, no numbers.";
    }
    return "";
  }

  window.TTAuth = { show, passwordError, nameError, resendWait, isLockout, LOCKED, loggedOut, mockNotice };
})();
