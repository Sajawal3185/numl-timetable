/* ==========================================================================
   tt-forgot.js  -  forgot-password.html (staff). Needs tt-config.js, tt-api.js, tt-auth.js.

   A teacher, HOD or admin with an email on their account resets their own
   password with a code sent to that email (from #86):
     1. They type their email or staff ID.
        POST /api/auth/forgot-password always gives the same answer, so this
        page can't be used to check who is registered.
     2. They type the 6-digit code and a new password twice.
        POST /api/auth/reset-password changes it; the code can't be used again
        and every old session ends.
   Accounts with no email (older staff IDs such as tr-100201) get no code: the
   page says to ask an admin. Admins set it from admin.html, which opens the
   API docs page's form for PUT /api/admin/users/{id} {password} (only for an
   account with no email, never an admin's). Coordinators can't: they may send
   only role and teacher_id. An admin's new password needs 12 characters; the
   server's 422 says so and this page shows it.
   Students use the Archive's forgot page.

   Every check here is only a hint; the backend rechecks all of them.
   ========================================================================== */
(function () {
  "use strict";

  const C = window.TT_CONFIG;
  const A = C.AUTH;
  const T = window.TTAuth;
  const $ = (id) => document.getElementById(id);

  const steps = { id: $("fpIdStep"), reset: $("fpResetStep"), done: $("fpDone") };
  let identifier = "";
  let stopResendWait = () => {};

  function goTo(step) {
    Object.keys(steps).forEach((k) => { steps[k].hidden = k !== step; });
    $("fpLinks").hidden = step === "done";
    const first = steps[step].querySelector("input, a");
    if (first) first.focus();
  }

  function clearPasswords() {
    $("fpPassword").value = "";
    $("fpPassword2").value = "";
  }

  if (T.mockNotice("fpDemo", [steps.id, steps.reset])) return;

  /* ---- Step 1: email or ID ---------------------------------------------- */
  steps.id.addEventListener("submit", async (event) => {
    event.preventDefault();
    const msg = $("fpIdMsg");
    const typed = $("fpId").value.trim().toLowerCase();
    if (!typed) { T.show(msg, "Enter your email or staff ID.", true); return; }

    const btn = $("fpIdBtn");
    btn.disabled = true;
    T.show(msg, "Sending…");
    try {
      await window.TTApi.request("POST", "/api/auth/forgot-password", { body: { identifier: typed }, redirectOn401: false, public: true });
      identifier = typed;
      T.show(msg, "");
      $("fpIdShown").textContent = identifier;
      $("fpUsername").value = identifier;   // pairs the new password with the account for password managers
      $("fpCode").value = "";
      lockResetForm(false);
      clearPasswords();
      T.show($("fpResetMsg"), "");
      stopResendWait();
      stopResendWait = T.resendWait($("fpResend"));
      goTo("reset");
    } catch (err) {
      T.show(msg, err.message, true);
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
      await window.TTApi.request("POST", "/api/auth/forgot-password", { body: { identifier }, redirectOn401: false, public: true });
      T.show(msg, "If that account has an email, a new code is on its way.");
      stopResendWait();
      stopResendWait = T.resendWait(btn);
    } catch (err) {
      T.show(msg, err.message, true);
      btn.disabled = false;
    }
  });

  steps.reset.addEventListener("submit", async (event) => {
    event.preventDefault();
    const msg = $("fpResetMsg");
    const code = $("fpCode").value.trim();
    const pw = $("fpPassword").value;
    const pw2 = $("fpPassword2").value;

    if (!new RegExp("^\\d{" + A.CODE_LENGTH + "}$").test(code)) {
      T.show(msg, "Enter the " + A.CODE_LENGTH + "-digit code from the email.", true);
      $("fpCode").focus();
      return;
    }
    const pwProblem = T.passwordError(pw, pw2);
    if (pwProblem) { T.show(msg, pwProblem, true); $("fpPassword").focus(); return; }

    const btn = $("fpResetBtn");
    btn.disabled = true;
    T.show(msg, "Changing…");   // re-enabled on an error below, unless locked
    try {
      await window.TTApi.request("POST", "/api/auth/reset-password", {
        body: { identifier, code, new_password: pw },
        redirectOn401: false,
        public: true
      });
      stopResendWait();
      clearPasswords();
      T.show(msg, "");
      T.loggedOut();   // the server ended every old session; forget them here too
      goTo("done");
    } catch (err) {
      if (T.isLockout(err)) {
        clearPasswords();
        lockResetForm(true);
        T.show(msg, T.LOCKED, true);
        return;
      }
      T.show(msg, err.message, true);
      $("fpCode").select();
      btn.disabled = false;
    }
  });
})();
