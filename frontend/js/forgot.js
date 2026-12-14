/* ==========================================================================
   forgot.js  -  forgot-password.html. Needs common.js, api.js, auth-steps.js.

   A student resets their own password with a code sent to their NUML email.
   Admins come here from the admin login (?for=admin): the code goes to their
   personal email, and the page leads back to the admin login. (Another admin
   can't set an admin's password: #128 refuses it for any account with an email.)
     1. They type their NUML email (students: email only, like the login).
        POST /api/auth/forgot-password always gives the same answer, so this
        page can't be used to check who is registered.
     2. They type the 6-digit code and a new password twice.
        POST /api/auth/reset-password changes it; the code can't be used again
        and every old session ends.
   From #86's tt-forgot.js.
   ========================================================================== */
(function () {
  "use strict";

  const S = NUML.authSteps;
  const R = S.RULES;
  const $ = (id) => document.getElementById(id);

  const steps = { id: $("fpIdStep"), reset: $("fpResetStep"), done: $("fpDone") };

  // From the admin login: back to it, no student signup link, and the admin
  // minimum of 12 characters (#132; the server checks it too).
  const forAdmin = new URLSearchParams(window.location.search).get("for") === "admin";
  const minPassword = forAdmin ? R.ADMIN_MIN_PASSWORD : R.MIN_PASSWORD;
  $("fpPassword").placeholder = minPassword + " to " + R.MAX_PASSWORD + " characters";
  if (forAdmin) {
    document.querySelectorAll("[data-login-link]").forEach((a) => { a.href = NUML.PAGES.adminLogin; });
    $("fpSignup").hidden = true;
    $("fpIdLabel").textContent = "Email";
    $("fpId").placeholder = "Your admin email";
    $("fpIntro").textContent = "We'll send a code to your admin email.";
    $("fpNoEmail").textContent = "If the email doesn't arrive, ask one of the other admins who can run commands " +
      "on the server: they reset it there (php artisan admin:reset-password, DEPLOY.md). It can't be set on the website.";
  }
  let identifier = "";
  let stopResendWait = () => {};

  function goTo(step) {
    Object.keys(steps).forEach((k) => { steps[k].hidden = k !== step; });
    $("fpLinks").hidden = step === "done";
    const first = steps[step].querySelector("input:not([hidden]), a");
    if (first) first.focus();
  }

  function clearPasswords() {
    $("fpPassword").value = "";
    $("fpPassword2").value = "";
  }

  if (S.mockNotice("fpDemo", [steps.id, steps.reset])) return;

  /* ---- Step 1: the email ------------------------------------------------ */
  steps.id.addEventListener("submit", async (event) => {
    event.preventDefault();
    const msg = $("fpIdMsg");
    const typed = $("fpId").value.trim().toLowerCase();
    if (!typed) { S.show(msg, "Enter your email.", true); return; }
    if (!typed.includes("@")) {   // email only, as on the login (Amna's review of #133)
      S.show(msg, "Type your email (like numl-f24-26789@numls.edu.pk), not a roll number or ID.", true);
      return;
    }

    const btn = $("fpIdBtn");
    btn.disabled = true;
    S.show(msg, "Sending…");
    try {
      await S.post("/api/auth/forgot-password", { identifier: typed });
      identifier = typed;
      S.show(msg, "");
      $("fpIdShown").textContent = identifier;
      $("fpUsername").value = identifier;   // pairs the new password with the account for password managers
      $("fpCode").value = "";
      lockResetForm(false);
      clearPasswords();
      S.show($("fpResetMsg"), "");
      stopResendWait();
      stopResendWait = S.resendWait($("fpResend"));
      goTo("reset");
    } catch (err) {
      S.show(msg, err.message, true);
    } finally {
      btn.disabled = false;
    }
  });

  /* ---- Step 2: code + new password -------------------------------------- */

  /* Locked (5 wrong codes): close the form and the resend button. Forgot-password
     still answers 202 while locked but sends nothing, so resending can't help. */
  function lockResetForm(locked) {
    if (locked) stopResendWait();
    ["fpCode", "fpPassword", "fpPassword2", "fpResetBtn", "fpResend"].forEach((id) => { $(id).disabled = locked; });
  }

  $("fpBack").addEventListener("click", () => { stopResendWait(); goTo("id"); });

  $("fpResend").addEventListener("click", async () => {
    const btn = $("fpResend");
    const msg = $("fpResetMsg");
    btn.disabled = true;   // one request at a time
    try {
      // Same endpoint as step 1: it sends at most one code a minute.
      await S.post("/api/auth/forgot-password", { identifier });
      S.show(msg, "If that account exists, a new code is on its way.");
      stopResendWait();
      stopResendWait = S.resendWait(btn);
    } catch (err) {
      S.show(msg, err.message, true);
      btn.disabled = false;
    }
  });

  steps.reset.addEventListener("submit", async (event) => {
    event.preventDefault();
    const msg = $("fpResetMsg");
    const code = $("fpCode").value.trim();

    if (!new RegExp("^\\d{" + R.CODE_LENGTH + "}$").test(code)) {
      S.show(msg, "Enter the " + R.CODE_LENGTH + "-digit code from the email.", true);
      $("fpCode").focus();
      return;
    }
    const pwProblem = S.passwordError($("fpPassword").value, $("fpPassword2").value, minPassword);
    if (pwProblem) { S.show(msg, pwProblem, true); $("fpPassword").focus(); return; }

    const btn = $("fpResetBtn");
    btn.disabled = true;
    S.show(msg, "Changing…");   // re-enabled on an error below, unless locked
    try {
      await S.post("/api/auth/reset-password", { identifier, code, new_password: $("fpPassword").value });
      stopResendWait();
      clearPasswords();
      S.show(msg, "");
      NUML.clearSession();   // the server ended every old session; forget them here too
      goTo("done");
    } catch (err) {
      if (S.isLockout(err)) {
        clearPasswords();
        lockResetForm(true);
        S.show(msg, S.LOCKED, true);
        return;
      }
      S.show(msg, err.message, true);
      $("fpCode").select();
      btn.disabled = false;
    }
  });
})();
