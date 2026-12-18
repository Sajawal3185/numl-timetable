/* ==========================================================================
   tt-signup.js  -  signup.html (teachers). Needs tt-config.js, tt-api.js, tt-auth.js.

   Teachers sign up with their NUML email (decided 3 Dec). There is no list of
   staff from the university, so the inbox is the proof (backend-php
   SignupController, signup.staff_domains):
     1. The teacher types name@numl.edu.pk. Student emails are sent to the
        Archive's signup; other domains are refused here AND on the server.
     2. Name, department, password. POST /api/auth/signup emails a 6-digit
        code. Nothing is an account yet.
     3. The code. POST /api/auth/verify-email creates a TEACHER account and
        logs them in; they land on their start page.

   The role is never sent: the backend decides it from the email, and signup
   never makes anyone more than a teacher (a coordinator or an admin makes a
   HOD; an admin makes a coordinator, or a coordinator hands over).

   GET /api/auth/signup-options says whether teacher signup is open
   (staff_signup) and which email endings it takes (staff_domains). Closed: the
   forms are hidden. A backend older than that field: the page assumes it is
   open with tt-config.js's STAFF_EMAIL_DOMAIN, and the server's "Signup is for
   students" answer is turned into the same closed message. The password goes to the server only
   and is cleared from the form once it has been sent.

   Every check here is only a hint; the backend rechecks all of them.
   ========================================================================== */
(function () {
  "use strict";

  const C = window.TT_CONFIG;
  const A = C.AUTH;
  const T = window.TTAuth;
  const $ = (id) => document.getElementById(id);

  const STUDENT_DOMAINS = ["numls.edu.pk", "numlit.edu.pk"];
  const steps = { email: $("suEmailStep"), details: $("suDetailsStep"), code: $("suCodeStep") };
  const deptSelect = $("suDept");

  let email = "";
  let staffDomains = [C.STAFF_EMAIL_DOMAIN];   // until signup-options answers
  let optionsLoad = null;                       // the one GET, shared
  let stopResendWait = () => {};

  function goTo(step) {
    Object.keys(steps).forEach((k) => { steps[k].hidden = k !== step; });
    const first = steps[step].querySelector("input:not([disabled]):not([hidden]), select:not([disabled]), a");
    if (first) first.focus();
  }

  function clearPasswords() {
    $("suPassword").value = "";
    $("suPassword2").value = "";
  }

  /* All public calls: no token, and a 401 is a message here, not a trip to the login. */
  function post(path, body) {
    return window.TTApi.request("POST", path, { body, redirectOn401: false, public: true });
  }

  /* null if it is a staff email, otherwise what to tell the person. */
  function emailError(typed) {
    const at = typed.indexOf("@");
    if (at < 1 || at !== typed.lastIndexOf("@") || /\s/.test(typed)) return "Enter your NUML email address.";
    const domain = typed.slice(at + 1);
    if (staffDomains.includes(domain)) return null;
    if (STUDENT_DOMAINS.includes(domain)) return "That's a student email. Students sign up in the Archive (link below).";
    return "Use your NUML email, ending in " + endings() + ".";
  }

  const endings = () => staffDomains.map((d) => "@" + d).join(" or ");

  /* Teacher signup is closed on the server: no form, one message. */
  function showClosed() {
    stopResendWait();
    clearPasswords();
    Object.values(steps).forEach((f) => { f.hidden = true; });
    $("suAfter").hidden = true;
    $("suClosed").hidden = false;
  }

  /* The server's answer when the email's domain is not open for signup and
     staff signup is closed (backend SignupController::numlEmail, api-contract.md).
     Only this exact start: any other 400 is shown as the server wrote it. */
  const isClosedAnswer = (err) => err && err.status === 400 && /^Signup is for students\./.test(err.message || "");

  function failed(msg, err) {
    if (isClosedAnswer(err)) { showClosed(); return; }
    T.show(msg, T.isLockout(err) ? T.LOCKED : err.message, true);
  }

  /* Departments, and whether signup is open. Asked once, when the page opens. */
  function loadOptions() {
    optionsLoad = optionsLoad || window.TTApi.request("GET", "/api/auth/signup-options", { redirectOn401: false, public: true })
      .then((options) => {
        if (options.staff_signup === false) { showClosed(); return options; }
        if (Array.isArray(options.staff_domains) && options.staff_domains.length) {
          staffDomains = options.staff_domains;
          $("suDomainHint").textContent = "Your official email, ending in " + endings() + ".";
          $("suEmail").placeholder = "name@" + staffDomains[0];
        }
        deptSelect.replaceChildren(option("", "Choose your department"));
        options.departments.forEach((d) => deptSelect.appendChild(option(d.id, d.name)));
        return options;
      })
      .catch((err) => { optionsLoad = null; throw err; });   // asked again on Continue
    return optionsLoad;
  }

  function option(value, text) {
    const o = document.createElement("option");
    o.value = value;
    o.textContent = text;
    return o;
  }

  /* Which department the account joins. Only that department's coordinator
     sees the new account (to link it to the teacher's classes), so a wrong
     pick here means nobody in their own department sees them. */
  function showDeptNote() {
    const note = $("suDeptNote");
    const chosen = deptSelect.selectedOptions[0];
    note.hidden = !deptSelect.value;
    note.textContent = deptSelect.value
      ? "You will join " + chosen.textContent + " as a teacher. Its coordinator links your account to your classes."
      : "";
  }
  deptSelect.addEventListener("change", showDeptNote);

  if (T.mockNotice("suDemo", Object.values(steps))) return;
  loadOptions().catch(() => {});   // a failure is shown when they press Continue

  /* ---- Step 1: email ---------------------------------------------------- */
  steps.email.addEventListener("submit", async (event) => {
    event.preventDefault();
    const msg = $("suEmailMsg");
    const typed = $("suEmail").value.trim().toLowerCase();
    if (!typed) { T.show(msg, "Enter your NUML email.", true); return; }

    const btn = steps.email.querySelector("button[type=submit]");
    btn.disabled = true;
    try {
      const options = await loadOptions();
      if (options.staff_signup === false) return;   // showClosed() already ran
    } catch (err) {
      T.show(msg, "Could not load the departments. " + err.message, true);
      return;
    } finally {
      btn.disabled = false;
    }

    const problem = emailError(typed);   // after the load: it needs staff_domains
    if (problem) { T.show(msg, problem, true); return; }
    email = typed;
    $("suUsername").value = email;   // pairs the password with the email for password managers
    $("suEmailShown").textContent = email;
    T.show(msg, "");
    goTo("details");
  });

  /* ---- Step 2: details -------------------------------------------------- */
  $("suChangeEmail").addEventListener("click", () => goTo("email"));

  steps.details.addEventListener("submit", async (event) => {
    event.preventDefault();
    const msg = $("suDetailsMsg");
    const name = $("suName").value.trim();

    // Quick checks, in the order of the form, so the first problem is shown
    const nameProblem = T.nameError(name);
    if (nameProblem) { T.show(msg, nameProblem, true); $("suName").focus(); return; }
    if (!deptSelect.value) { T.show(msg, "Choose your department.", true); deptSelect.focus(); return; }
    const pwProblem = T.passwordError($("suPassword").value, $("suPassword2").value);
    if (pwProblem) { T.show(msg, pwProblem, true); $("suPassword").focus(); return; }

    const btn = $("suDetailsBtn");
    btn.disabled = true;
    T.show(msg, "Sending the code…");
    try {
      await post("/api/auth/signup", {
        email, name, password: $("suPassword").value, department_id: Number(deptSelect.value)
      });
      clearPasswords();   // sent: no need to keep it in the page
      T.show(msg, "");
      $("suCodeEmail").textContent = email;
      $("suCodeDept").textContent = deptSelect.selectedOptions[0].textContent;
      $("suCode").value = "";
      lockCodeForm(false);
      T.show($("suCodeMsg"), "");
      stopResendWait();
      stopResendWait = T.resendWait($("suResend"));
      goTo("code");
    } catch (err) {
      // 409: this email already has an account (the server says so)
      failed(msg, err);
    } finally {
      btn.disabled = false;
    }
  });

  /* ---- Step 3: code ----------------------------------------------------- */

  /* Locked (5 wrong codes): close the code form and the resend button, so nobody
     keeps asking for codes that can't work. "Change details" stays open. */
  function lockCodeForm(locked) {
    if (locked) stopResendWait();
    ["suCode", "suCodeBtn", "suResend"].forEach((id) => { $(id).disabled = locked; });
  }

  $("suResend").addEventListener("click", async () => {
    const btn = $("suResend");
    const msg = $("suCodeMsg");
    btn.disabled = true;   // one request at a time
    try {
      await post("/api/auth/resend-code", { email });
      T.show(msg, "A new code is on its way.");
      stopResendWait();
      stopResendWait = T.resendWait(btn);
    } catch (err) {
      if (T.isLockout(err)) {
        lockCodeForm(true);
        T.show(msg, T.LOCKED, true);
        return;
      }
      if (isClosedAnswer(err)) { showClosed(); return; }   // closed while the code was in the inbox
      T.show(msg, err.status === 400 ? err.message + " Use \"Change details\" to send it again." : err.message, true);
      btn.disabled = false;
    }
  });

  // Back to the form: the password was cleared after sending, so it is typed again
  $("suBack").addEventListener("click", () => goTo("details"));

  steps.code.addEventListener("submit", async (event) => {
    event.preventDefault();
    const msg = $("suCodeMsg");
    const code = $("suCode").value.trim();
    if (!new RegExp("^\\d{" + A.CODE_LENGTH + "}$").test(code)) {
      T.show(msg, "Enter the " + A.CODE_LENGTH + "-digit code from the email.", true);
      return;
    }

    const btn = $("suCodeBtn");
    btn.disabled = true;
    T.show(msg, "Checking…");
    try {
      const res = await post("/api/auth/verify-email", { email, code });
      stopResendWait();
      window.TTApi.setToken(res.token);   // the token only, never the user object
      window.TTApi.flagFreshLogin(res.user);
      if (res.user.role === "student") {  // can't happen from this page; just in case
        window.TTApi.studentToArchive(res.user);
        return;
      }
      T.show(msg, "Account created. Opening your timetable…");
      window.location.replace(C.START_PAGE[res.user.role] || C.PAGES.timetable);
    } catch (err) {
      if (T.isLockout(err)) {
        lockCodeForm(true);
        T.show(msg, T.LOCKED, true);
        return;
      }
      if (isClosedAnswer(err)) { showClosed(); return; }
      T.show(msg, err.message, true);
      $("suCode").select();
      btn.disabled = false;
    }
  });
})();
