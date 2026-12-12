/* ==========================================================================
   signup.js  -  signup.html (students only). Needs common.js, api.js, auth-steps.js.

   There is no list of students from the university, so the NUML student email
   is the proof of identity (backend-php SignupController):
     1. The student types their email: numl-f24-26789@numls.edu.pk or
        numl-isb-f25-23367@numlit.edu.pk. Anything else is refused here AND on
        the server (staff signup is closed: signup.staff_domains is empty).
     2. They fill in the form. POST /api/auth/signup emails a 6-digit code.
        Nothing is an account yet.
     3. They type the code. POST /api/auth/verify-email creates the student
        account and logs them in; they land on the dashboard.

   The role is never sent: the backend decides it from the email. The password
   goes to the server only and is cleared from the form once it has been sent.
   From #86's tt-signup.js, without the staff branch.
   ========================================================================== */
(function () {
  "use strict";

  const S = NUML.authSteps;
  const R = S.RULES;
  const $ = (id) => document.getElementById(id);

  const steps = { email: $("suEmailStep"), details: $("suDetailsStep"), code: $("suCodeStep") };
  const deptSelect = $("suDept");
  const sectionSelect = $("suSection");

  let email = "";
  let options = null;          // {departments, sections} from the server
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

  if (S.mockNotice("suDemo", Object.values(steps))) return;

  /* ---- Step 1: email ---------------------------------------------------- */
  steps.email.addEventListener("submit", async (event) => {
    event.preventDefault();
    const msg = $("suEmailMsg");
    const typed = $("suEmail").value.trim().toLowerCase();
    if (!typed) { S.show(msg, "Enter your NUML student email.", true); return; }

    const problem = S.studentEmailError(typed);
    if (problem) { S.show(msg, problem, true); return; }

    email = typed;
    $("suUsername").value = email;   // pairs the password with the email for password managers
    $("suEmailShown").textContent = email;
    S.show(msg, "");

    if (!options) {
      const btn = steps.email.querySelector("button[type=submit]");
      btn.disabled = true;
      try {
        options = await NUML.api("/api/auth/signup-options");
        fillDepartments();
      } catch (err) {
        S.show(msg, "Could not load the departments. " + err.message, true);
        return;
      } finally {
        btn.disabled = false;
      }
    }
    goTo("details");
  });

  /* ---- Step 2: details -------------------------------------------------- */
  function option(value, text) {
    const o = document.createElement("option");
    o.value = value;
    o.textContent = text;
    return o;
  }

  function fillDepartments() {
    deptSelect.replaceChildren(option("", "Choose your department"));
    options.departments.forEach((d) => deptSelect.appendChild(option(d.id, d.name)));
  }

  deptSelect.addEventListener("change", () => {
    const deptId = Number(deptSelect.value);
    const list = deptId ? options.sections.filter((s) => s.department_id === deptId) : [];
    sectionSelect.replaceChildren(option("", deptId
      ? (list.length ? "Choose your section" : "No sections yet: ask an admin to add yours")
      : "Choose your department first"));
    list.forEach((s) => sectionSelect.appendChild(option(s.id, s.name)));
    sectionSelect.disabled = list.length === 0;
  });

  $("suChangeEmail").addEventListener("click", () => goTo("email"));

  steps.details.addEventListener("submit", async (event) => {
    event.preventDefault();
    const msg = $("suDetailsMsg");
    const name = $("suName").value.trim();
    const roll = $("suRoll").value.trim().toLowerCase();

    // Quick checks, in the order of the form, so the first problem is shown
    const nameProblem = S.nameError(name);
    if (nameProblem) { S.show(msg, nameProblem, true); $("suName").focus(); return; }
    if (!deptSelect.value) { S.show(msg, "Choose your department.", true); deptSelect.focus(); return; }
    if (!sectionSelect.value) { S.show(msg, "Choose your section.", true); sectionSelect.focus(); return; }
    if (!R.ROLL_NUMBER.test(roll)) { S.show(msg, "Roll number should look like se-9244330.", true); $("suRoll").focus(); return; }
    const pwProblem = S.passwordError($("suPassword").value, $("suPassword2").value);
    if (pwProblem) { S.show(msg, pwProblem, true); $("suPassword").focus(); return; }

    const body = {
      email, name, password: $("suPassword").value,
      department_id: Number(deptSelect.value), section_id: Number(sectionSelect.value), roll_number: roll
    };

    const btn = $("suDetailsBtn");
    btn.disabled = true;
    S.show(msg, "Sending the code…");
    try {
      await S.post("/api/auth/signup", body);
      clearPasswords();   // sent: no need to keep it in the page
      S.show(msg, "");
      $("suCodeEmail").textContent = email;
      $("suCode").value = "";
      lockCodeForm(false);
      S.show($("suCodeMsg"), "");
      stopResendWait();
      stopResendWait = S.resendWait($("suResend"));
      goTo("code");
    } catch (err) {
      // 409: the email or the roll number has an account; the server says which
      S.show(msg, S.isLockout(err) ? S.LOCKED : err.message, true);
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
      await S.post("/api/auth/resend-code", { email });
      S.show(msg, "A new code is on its way.");
      stopResendWait();
      stopResendWait = S.resendWait(btn);
    } catch (err) {
      if (S.isLockout(err)) {
        lockCodeForm(true);
        S.show(msg, S.LOCKED, true);
        return;
      }
      S.show(msg, err.status === 400 ? err.message + " Use \"Change details\" to send it again." : err.message, true);
      btn.disabled = false;
    }
  });

  // Back to the form: the password was cleared after sending, so it is typed again
  $("suBack").addEventListener("click", () => goTo("details"));

  steps.code.addEventListener("submit", async (event) => {
    event.preventDefault();
    const msg = $("suCodeMsg");
    const code = $("suCode").value.trim();
    if (!new RegExp("^\\d{" + R.CODE_LENGTH + "}$").test(code)) {
      S.show(msg, "Enter the " + R.CODE_LENGTH + "-digit code from the email.", true);
      return;
    }

    const btn = $("suCodeBtn");
    btn.disabled = true;
    S.show(msg, "Checking…");
    try {
      const res = await S.post("/api/auth/verify-email", { email, code });
      stopResendWait();
      S.loggedIn(res);
    } catch (err) {
      if (S.isLockout(err)) {
        lockCodeForm(true);
        S.show(msg, S.LOCKED, true);
        return;
      }
      S.show(msg, err.message, true);
      $("suCode").select();
      btn.disabled = false;
    }
  });
})();
