/* ==========================================================================
   tt-admin-users.js  -  admin-users.html (admin only): every account in one table.

   GET /api/admin/users?search=&role=&department_id=&skip=&limit=   the list
   GET /api/departments                                            the department filter
   GET /api/teachers                                               teacher records to link
   PUT /api/admin/users/{id}   {name?, role?, department_id?, teacher_id?}
       only the fields that changed are sent; the backend's own rules apply
       (one HOD and one coordinator per department, a teacher record of the
       user's department, ...) and its message is shown on the row.

   Staff rows (teacher, coordinator, HOD) can change name, role, department and
   linked teacher. Students and admins can change their name only here.
   ========================================================================== */
(async function () {
  "use strict";

  const me = await TT.init({ allowed: ["admin"] });
  if (!me) return;

  const api = window.TTApi;
  const $ = (id) => document.getElementById(id);
  const PAGE = 100;
  const STAFF = ["teacher", "coordinator", "hod"];
  const ROLE_LABEL = { teacher: "Teacher", coordinator: "Coordinator", hod: "HOD", student: "Student", admin: "Admin" };

  let depts = [];
  let teachers = [];
  let skip = 0;
  let run = 0;   // a newer search makes older answers stale

  try {
    [depts, teachers] = await Promise.all([api.request("GET", "/api/departments"), api.request("GET", "/api/teachers")]);
  } catch (err) {
    TT.showError($("auSummary"), err);
    return;
  }
  const deptName = {};
  depts.forEach((d) => {
    deptName[d.id] = d.name + " (" + d.code + ")";
    $("auDept").appendChild(TT.el("option", { text: deptName[d.id], attrs: { value: d.id } }));
  });
  const teacherById = {};
  teachers.forEach((t) => { teacherById[t.id] = t; });

  // The role filter can come from the link: admin-users.html?role=student
  const fromUrl = new URLSearchParams(window.location.search).get("role");
  if (fromUrl && ROLE_LABEL[fromUrl]) $("auRole").value = fromUrl;

  function option(value, text, selected) {
    const o = TT.el("option", { text, attrs: { value } });
    if (selected) o.selected = true;
    return o;
  }

  function teacherSelect(u, deptId) {
    const sel = TT.el("select", { attrs: { "aria-label": "Linked teacher of " + u.name } });
    sel.appendChild(option("", "Not linked", u.teacher_id == null));
    teachers
      .filter((t) => t.department_id === deptId && (t.user_id == null || t.user_id === u.id))
      .sort((a, b) => a.name.localeCompare(b.name))
      .forEach((t) => sel.appendChild(option(String(t.id), t.name, t.id === u.teacher_id)));
    return sel;
  }

  function row(u) {
    const staff = STAFF.includes(u.role);
    const msg = TT.el("p", { className: "form-msg au-row-msg", attrs: { role: "status" } });
    const name = TT.el("input", { attrs: { type: "text", value: u.name, maxlength: "100", "aria-label": "Name of " + u.name } });

    let role = null, dept = null, link = null;
    if (staff) {
      role = TT.el("select", { attrs: { "aria-label": "Role of " + u.name } });
      ["teacher", "coordinator"].concat(u.role === "hod" ? ["hod"] : []).forEach((r) => role.appendChild(option(r, ROLE_LABEL[r], r === u.role)));
      dept = TT.el("select", { attrs: { "aria-label": "Department of " + u.name } });
      depts.forEach((d) => dept.appendChild(option(String(d.id), deptName[d.id], d.id === u.department_id)));
      link = teacherSelect(u, u.department_id);
      dept.addEventListener("change", () => {
        const fresh = teacherSelect(u, Number(dept.value));
        link.replaceWith(fresh);
        link = fresh;
      });
    }

    // Same warning as the Admin page: an account linked to someone else's classes.
    const linked = u.teacher_id != null ? teacherById[u.teacher_id] : null;
    const plain = (n) => String(n || "").toLowerCase().replace(/[.,]/g, " ").replace(/\b(dr|mr|mrs|ms|miss|prof|engr)\b/g, "").replace(/\s+/g, " ").trim();
    const wrong = linked && plain(linked.name) !== plain(u.name);

    const save = TT.el("button", { className: "btn small solid", text: "Save", attrs: { type: "button" } });
    save.addEventListener("click", async () => {
      const body = {};
      if (name.value.trim() !== u.name) body.name = name.value.trim();
      if (staff) {
        if (role.value !== u.role) body.role = role.value;
        if (Number(dept.value) !== u.department_id) body.department_id = Number(dept.value);
        const t = link.value === "" ? null : Number(link.value);
        if (t !== (u.teacher_id == null ? null : u.teacher_id)) body.teacher_id = t;
      }
      if (!Object.keys(body).length) {
        msg.textContent = "Nothing changed.";
        msg.className = "form-msg au-row-msg";
        return;
      }
      save.disabled = true;
      msg.textContent = "Saving…";
      msg.className = "form-msg au-row-msg";
      try {
        const updated = await api.request("PUT", "/api/admin/users/" + u.id, { body });
        // teacher records may have changed hands: reload them, then redraw this row
        teachers = await api.request("GET", "/api/teachers");
        Object.keys(teacherById).forEach((k) => delete teacherById[k]);
        teachers.forEach((t) => { teacherById[t.id] = t; });
        const fresh = row(updated);
        tr.replaceWith(fresh);
        const done = fresh.querySelector(".au-row-msg");
        TT.showMsg(done, "Saved.", "ok");
        done.classList.add("au-row-msg");
      } catch (err) {
        TT.showError(msg, err);
        save.disabled = false;
      }
    });

    const tr = TT.el("tr", {}, [
      TT.el("td", {}, [name, wrong ? TT.el("p", { className: "form-msg error", text: "\u26a0 Linked to " + linked.name + "'s classes" }) : null]),
      TT.el("td", { text: u.identifier }),
      TT.el("td", {}, [staff ? role : TT.el("span", { text: ROLE_LABEL[u.role] || u.role })]),
      TT.el("td", {}, [staff ? dept : TT.el("span", { text: deptName[u.department_id] || "-" })]),
      TT.el("td", {}, [staff ? link : TT.el("span", { text: "-" })]),
      TT.el("td", {}, [save, msg])
    ]);
    return tr;
  }

  async function load(more) {
    const mine = ++run;
    if (!more) skip = 0;
    const query = { skip, limit: PAGE };
    if ($("auSearch").value.trim()) query.search = $("auSearch").value.trim();
    if ($("auRole").value) query.role = $("auRole").value;
    if ($("auDept").value) query.department_id = $("auDept").value;
    let users;
    try {
      users = await api.request("GET", "/api/admin/users", { query });
    } catch (err) {
      if (mine === run) TT.showError($("auSummary"), err);
      return;
    }
    if (mine !== run) return;

    const table = $("auTable");
    if (!more) {
      TT.clear(table);
      table.appendChild(TT.el("thead", {}, [TT.el("tr", {}, ["Name", "Login ID", "Role", "Department", "Linked teacher", ""]
        .map((h) => TT.el("th", { text: h })))]));
      table.appendChild(TT.el("tbody"));
    }
    const body = table.querySelector("tbody");
    users.forEach((u) => body.appendChild(row(u)));
    skip += users.length;

    const shown = body.children.length;
    $("auEmpty").hidden = shown > 0;
    table.parentElement.hidden = shown === 0;
    $("auMore").hidden = users.length < PAGE;
    $("auSummary").textContent = shown + (shown === 1 ? " account" : " accounts") + (users.length < PAGE ? "." : " shown so far.");
    $("auSummary").className = "form-msg";
  }

  let typing;
  $("auSearch").addEventListener("input", () => { clearTimeout(typing); typing = setTimeout(() => load(false), 300); });
  $("auRole").addEventListener("change", () => load(false));
  $("auDept").addEventListener("change", () => load(false));
  $("auFilters").addEventListener("submit", (e) => { e.preventDefault(); load(false); });
  $("auMore").addEventListener("click", () => load(true));

  load(false);
})();
