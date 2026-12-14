/* ==========================================================================
   auth-steps.js  -  shared by signup.html and forgot-password.html.
   Load order: common.js, api.js, auth-steps.js, then the page's script.

   From #86's tt-auth.js, for the Archive only (decided 30 Nov): signup is for
   students, with a NUML student email; forgot-password is for students.
   The backend rechecks everything (SignupController); these only catch typos.
   ========================================================================== */
(function () {
  "use strict";

  const RULES = Object.freeze({
    // numl-f24-26789@numls.edu.pk, numl-isb-f25-23367@numlit.edu.pk
    // (backend config/timetable.php signup.student_patterns)
    STUDENT_EMAILS: Object.freeze([
      /^numl-[a-z]\d{2}-\d+@numls\.edu\.pk$/,
      /^numl-[a-z]{2,5}-[a-z]\d{2}-\d+@numlit\.edu\.pk$/
    ]),
    STUDENT_DOMAINS: Object.freeze(["numls.edu.pk", "numlit.edu.pk"]),
    ROLL_NUMBER: /^[a-z]{2,4}-\d{6,8}$/,   // Identifiers::ROLL_NUMBER_PATTERN
    MIN_PASSWORD: NUML.MIN_PASSWORD,      // 8
    ADMIN_MIN_PASSWORD: 12,               // Security::ADMIN_MIN_PASSWORD (#132)
    MAX_PASSWORD: 72,                     // bytes: bcrypt's limit, which the backend enforces
    CODE_LENGTH: 6,
    RESEND_SECONDS: 60
  });

  function show(node, text, isError) {
    node.textContent = text || "";
    node.className = isError ? "msg error" : "msg";
  }

  /* POST to a public signup/forgot endpoint. */
  function post(path, body) {
    return NUML.api(path, { method: "POST", body });
  }

  /* null if this is a student email the backend will take, otherwise the error sentence. */
  function studentEmailError(email) {
    const at = email.indexOf("@");
    if (at < 1 || at !== email.lastIndexOf("@") || /\s/.test(email)) {
      return "Enter your NUML student email address.";
    }
    if (RULES.STUDENT_EMAILS.some((re) => re.test(email))) return null;
    const domain = email.slice(at + 1);
    if (RULES.STUDENT_DOMAINS.includes(domain)) {
      return "This student email is not in a format we know. It should look like " +
        "numl-f24-26789@numls.edu.pk or numl-isb-f25-23367@numlit.edu.pk.";
    }
    if (domain === "numl.edu.pk") {
      return "Signup here is for students. Teachers sign up in the Timetable (Log in, then \"New teacher? Create an account\").";
    }
    return "Signup is for students. Use your NUML student email (ending in @numls.edu.pk or @numlit.edu.pk).";
  }

  /* The backend's password rules: at least 8 characters (12 for an admin, on
     the admin forgot page: pass RULES.ADMIN_MIN_PASSWORD as min) (Laravel's min
     counts letters, so an emoji is one) and at most 72 BYTES, bcrypt's limit
     (backend MaxBytes). The two differ for anything but plain English: an Urdu
     letter is 2 bytes in UTF-8, an emoji 4. So the messages say which one. */
  function passwordError(pw, pw2, min = RULES.MIN_PASSWORD) {
    if (Array.from(pw).length < min) return "Password must be at least " + min + " characters.";
    if (new TextEncoder().encode(pw).length > RULES.MAX_PASSWORD) {
      return "That password is too long. It can be up to " + RULES.MAX_PASSWORD + " bytes: an English letter, digit or " +
        "symbol is 1, an Urdu letter 2, an emoji 4.";
    }
    return pw === pw2 ? null : "The two passwords don't match.";
  }

  /* Disables the button and counts down; returns a function that stops it and
     puts the label back (it leaves disabled as it is). Counted from a deadline,
     not by ticks: browsers slow timers down in a background tab, which is
     exactly where people are while they fetch the code from their mail. */
  /* resendWait, isLockout and mockNotice have twins in the Timetable's
     js/timetable/tt-auth.js (the two apps share no scripts). A fix to one
     belongs in the other too. */
  function resendWait(btn) {
    const deadline = Date.now() + RULES.RESEND_SECONDS * 1000;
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

  /* 5 wrong codes lock the email for an hour (backend EmailCodes). Then neither
     the code nor a new one can work, so the pages close the code form instead of
     inviting more tries. The per-address limit is a 429 too, but it lasts a
     minute: that one is just a message. They differ in their exact detail
     ("Too many attempts. Try again later." vs Laravel's "Too Many Attempts."),
     and only the limit has Retry-After. The detail decides, because a browser
     on another origin can't read Retry-After unless CORS exposes it. */
  const LOCK_DETAIL = "Too many attempts. Try again later.";   // EmailCodes::TOO_MANY
  const LOCKED = "Too many wrong codes for this email, so it is locked for an hour. " +
    "Please try again later: a new code won't work before then.";
  function isLockout(err) {
    return Boolean(err) && err.status === 429 && err.detail === LOCK_DETAIL && err.retryAfter == null;
  }

  /* After signup: the new student is logged in and goes to their dashboard. */
  function loggedIn(res) {
    // Only a real {token, user} logs anyone in; anything else is an error the page shows.
    if (!res || typeof res.token !== "string" || !res.token || !res.user || typeof res.user.role !== "string") {
      throw new Error("The server sent an unexpected answer. Please try again later.");
    }
    NUML.setToken(res.token);
    NUML.setUser(res.user);
    window.location.replace(NUML.homeFor(res.user));
  }

  /* Mock mode (API_BASE "" in api.js) has no email: say so and keep the forms closed. */
  function mockNotice(noteId, forms) {
    if (NUML.API_BASE) return false;
    const note = document.getElementById(noteId);
    note.hidden = false;
    note.textContent = "Demo mode: this page needs the real backend, because it sends a code by email. " +
      "Set API_BASE in js/api.js.";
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

  NUML.authSteps = { RULES, show, post, studentEmailError, passwordError, nameError, resendWait, isLockout, LOCKED, loggedIn, mockNotice };
})();
