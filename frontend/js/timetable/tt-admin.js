/* ==========================================================================
   tt-admin.js  -  admin.html (admin only).

   1. The link to the backend's /docs page (in mock mode there is no backend,
      so /docs does not exist; the page says so instead of a link that would 404).
   2. Create an account:  GET  /api/departments   fills the dropdown
                          POST /api/auth/users     {name, identifier, password, role, department_id}
      Roles here: teacher and coordinator (one per department: the backend
      refuses a second). Students sign up on the student page; admin accounts
      are made on the server (php artisan admin:create).
   ========================================================================== */
(async function () {
  "use strict";

  const me = await TT.init({ allowed: ["admin"] });
  if (!me) return;

  const api = window.TTApi;
  const $ = (id) => document.getElementById(id);

  // 1. The /docs link
  const slot = $("adminDocs");
  const base = window.TT_CONFIG.API_BASE;
  if (base) {
    const url = base.replace(/\/+$/, "") + "/docs";
    slot.appendChild(TT.el("a", { className: "btn solid", text: "Open " + url, attrs: { href: url, target: "_blank", rel: "noopener" } }));
  } else {
    slot.className = "warn";
    slot.textContent = "Demo mode: no backend is connected, so /docs is not available. " +
      "Set API_BASE in js/timetable/tt-config.js to the backend address to get the link.";
  }

  // 2. Create an account
  const form = $("adUserForm");
  const msg = $("adMsg");

  function say(text, kind) {
    msg.textContent = text;
    msg.className = "form-msg " + (kind || "");
  }

  try {
    const depts = await api.request("GET", "/api/departments");
    (depts || []).forEach((d) => {
      $("adDept").appendChild(TT.el("option", { text: d.name + " (" + d.code + ")", attrs: { value: d.id } }));
    });
  } catch (err) {
    say("Could not load departments: " + err.message, "error");
  }

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const body = {
      name: $("adName").value.trim(),
      identifier: $("adIdentifier").value.trim(),
      password: $("adPassword").value,
      role: $("adRole").value,
      department_id: Number($("adDept").value)
    };

    if (!body.name || !body.identifier) return say("Name and Login ID are required.", "error");
    if (body.password.length < 8) return say("Password must be at least 8 characters.", "error");
    if (!body.department_id) return say("Pick a department.", "error");

    $("adCreate").disabled = true;
    say("Creating…");
    try {
      const user = await api.request("POST", "/api/auth/users", { body });
      say("Account created: " + user.name + " (" + user.role + "), login ID " + user.identifier + ".", "ok");
      form.reset();
    } catch (err) {
      say("Not created: " + err.message, "error");
    } finally {
      $("adCreate").disabled = false;
    }
  });
})();
