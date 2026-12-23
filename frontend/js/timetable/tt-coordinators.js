/* ==========================================================================
   tt-coordinators.js  -  coordinator-management.html (the HOD only).

   R23-R28 of web_hod.docx. The HOD sees their department's teachers and its
   coordinator, removes the coordinator and appoints another (Q1: one per
   department, so the current one goes back to teacher first). The backend
   (RoleChange) lets a HOD change nothing else: no name, no teacher record, no
   other role, no other department (Q8).
     GET /api/admin/users?department_id=   the department's teachers + coordinator
     PUT /api/admin/users/{id} {role: "coordinator"}  appoint
                               {role: "teacher"}      remove
   The role is read from the database on every request, so the person's next
   page load shows their new pages (R27, R28).
   ========================================================================== */
(async function () {
  "use strict";

  const me = await TT.init({ allowed: ["hod"] });
  if (!me) return;

  const el = TT.el;
  const api = window.TTApi;
  const $ = (id) => document.getElementById(id);
  const msg = (text, kind) => TT.showMsg($("cmMsg"), text, kind);

  // Mock mode has no users screen (Q13: the nav only).
  if (api.isMock) {
    $("cmNotice").hidden = false;
    $("cmNotice").textContent = "Demo mode: this page needs the real backend (staff accounts are not in the sample data). " +
      "Set API_BASE in js/timetable/tt-config.js.";
    return;
  }
  if (me.department_id == null) {
    $("cmNotice").hidden = false;
    $("cmNotice").textContent = "Your account has no department yet. Ask an admin to set it.";
    return;
  }

  let dept = { code: "your department", name: "" };

  function button(text, onClick) {
    const b = el("button", { className: "btn small dark", text, attrs: { type: "button" } });
    b.addEventListener("click", onClick);
    return b;
  }

  async function load() {
    let users;
    try {
      users = await api.request("GET", "/api/admin/users", { query: { department_id: me.department_id, limit: 200 } });
    } catch (err) {
      TT.showError($("cmMsg"), err);
      return null;
    }
    // the coordinator first, then the teachers by name (the server sorts by name)
    users = users.filter((u) => u.role === "coordinator").concat(users.filter((u) => u.role === "teacher"));
    const coordinator = users.find((u) => u.role === "coordinator") || null;

    const tableEl = $("cmTable");
    TT.clear(tableEl);
    $("cmEmpty").hidden = users.length > 0;
    if (users.length) {
      tableEl.appendChild(el("thead", {}, [el("tr", {}, ["Name", "Role", "Logs in with", ""]
        .map((h) => el("th", { text: h, attrs: { scope: "col" } })))]));
      tableEl.appendChild(el("tbody", {}, users.map((u) => row(u, coordinator))));
    }
    return coordinator;
  }

  function row(u, coordinator) {
    const actions = el("td", { className: "dp-row-actions" });
    if (u.role === "coordinator") {
      actions.appendChild(button("Remove as coordinator", () => change(u, "teacher",
        "Remove " + u.name + " as coordinator of " + dept.code + "?\n\nThey become a teacher on their next page load.",
        u.name + " is a teacher now. " + dept.code + " has no coordinator until you make someone coordinator.")));
    } else {
      const make = button("Make coordinator", () => change(u, "coordinator",
        "Make " + u.name + " the coordinator of " + dept.code + "?\n\nThey prepare the department's timetable and send it to you for review.",
        u.name + " is now the coordinator of " + dept.code + "."));
      if (coordinator) {
        make.disabled = true;
        make.title = dept.code + " already has a coordinator (" + coordinator.name + "). Remove them first.";
      }
      actions.appendChild(make);
    }
    return el("tr", {}, [
      el("td", { text: u.name }),
      el("td", {}, [el("span", { className: "dp-role " + u.role, text: TT.ROLE_LABEL[u.role] || u.role })]),
      el("td", { text: u.email || u.identifier || "—" }),
      actions
    ]);
  }

  async function change(u, role, question, done) {
    if (!window.confirm(question)) return;
    msg("Saving…");
    try {
      await api.request("PUT", "/api/admin/users/" + u.id, { body: { role } });
    } catch (err) {
      await load();
      TT.showError($("cmMsg"), err);   // 409 "SE already has a coordinator (...)" and the like
      return;
    }
    await load();
    msg(done, "ok");
  }

  try {
    const depts = await api.request("GET", "/api/departments");
    dept = depts.find((x) => x.id === me.department_id) || dept;
  } catch (err) { /* the title keeps its plain text */ }
  if (dept.name) $("cmTitle").textContent = "Coordinator Management: " + dept.name + " (" + dept.code + ")";

  msg("Loading…");
  const coordinator = await load();
  if (coordinator !== undefined && $("cmMsg").textContent === "Loading…") {
    msg(coordinator
      ? "Coordinator: " + coordinator.name + ". Remove the current coordinator first to make someone else coordinator."
      : dept.code + " has no coordinator. Make a teacher coordinator.");
  }
})();
