/* ==========================================================================
   tt-admin.js  -  admin.html (admin only).

   2. Create an account:  GET  /api/departments   fills the dropdown
                          POST /api/auth/users     {name, identifier, password, role, department_id}
      Roles here: teacher and coordinator (one per department: the backend
      refuses a second). Students sign up on the student page; admin accounts
      are made on the server (php artisan admin:create).
   3. Teachers without an account:
                          GET  /api/teachers?unlinked=true   teacher records with no login
                          PUT  /api/admin/users/{id}  {teacher_id}   links the new account
      "Create account" on a row fills the form; once the account is made it
      is linked to that teacher, so their classes show when they log in.
   4. Accounts linked to a different teacher:
                          GET  /api/teachers           every teacher record (+ user_id for an admin)
                          GET  /api/admin/users?role=  the teacher, HOD and coordinator accounts
      Lists every account whose name differs from its linked teacher record's
      name (titles like Dr. / Mr. and dots ignored), with a link to fix it on
      Department > Staff.
   5. Overview (top of the page): live counts, each a link to its page.
        Departments    GET /api/departments
        Teachers       GET /api/admin/users?role=teacher (+ hod, coordinator)
        Students       GET /api/admin/users?role=student
        Classes a week GET /api/timetable?limit=2000
        Swap requests  GET /api/swap-requests (an admin sees every pending one)
        Makeup classes GET /api/makeup (scheduled ones dated this week, Mon-Sun)
        No account     GET /api/teachers?unlinked=true
   6. Setup checklist: one line per setup step, green when done, orange with
      what is left and a link to fix it (GET /api/rooms, /api/teachers,
      /api/courses, /api/sections, /api/timetable).
   ========================================================================== */
(async function () {
  "use strict";

  const me = await TT.init({ allowed: ["admin"] });
  if (!me) return;

  const api = window.TTApi;
  const $ = (id) => document.getElementById(id);

  // 2. Create an account
  const form = $("adUserForm");
  const msg = $("adMsg");

  function say(text, kind) {
    msg.textContent = text;
    msg.className = "form-msg " + (kind || "");
  }

  const deptName = {};
  try {
    const depts = await api.request("GET", "/api/departments");
    (depts || []).forEach((d) => {
      deptName[d.id] = d.name + " (" + d.code + ")";
      $("adDept").appendChild(TT.el("option", { text: deptName[d.id], attrs: { value: d.id } }));
    });
  } catch (err) {
    say("Could not load departments: " + err.message, "error");
  }

  // 3. Teachers without an account
  let linkTo = null;   // the teacher record the form is filled for, if any

  function fillFor(t) {
    linkTo = t;
    $("adName").value = t.name;
    $("adIdentifier").value = "";
    $("adPassword").value = "";
    $("adRole").value = "teacher";
    if (t.department_id != null) $("adDept").value = String(t.department_id);
    say("Creating an account for " + t.name + ". Choose a login ID and password, then Create account.");
    form.scrollIntoView({ behavior: "smooth", block: "start" });
    $("adIdentifier").focus();
  }

  async function loadUnlinked() {
    const table = $("adUnlinkedTable");
    TT.clear(table);
    let rows = [];
    try {
      rows = await api.request("GET", "/api/teachers", { query: { unlinked: "true" } });
    } catch (err) {
      $("adUnlinkedMsg").textContent = "Could not load the teachers: " + err.message;
      $("adUnlinkedMsg").className = "form-msg error";
      return;
    }
    $("adUnlinkedEmpty").hidden = rows.length > 0;
    table.parentElement.hidden = rows.length === 0;
    if (!rows.length) return;
    table.appendChild(TT.el("thead", {}, [TT.el("tr", {}, [
      TT.el("th", { text: "Teacher" }), TT.el("th", { text: "Department" }), TT.el("th", { text: "" })
    ])]));
    const body = TT.el("tbody");
    rows.forEach((t) => {
      const btn = TT.el("button", { className: "btn small solid", text: "Create account", attrs: { type: "button" } });
      btn.addEventListener("click", () => fillFor(t));
      body.appendChild(TT.el("tr", {}, [
        TT.el("td", {}, [TT.el("strong", { text: t.name })]),
        TT.el("td", { text: deptName[t.department_id] || "-" }),
        TT.el("td", {}, [btn])
      ]));
    });
    table.appendChild(body);
  }
  loadUnlinked();

  // 4. Accounts linked to a different teacher
  const TITLES = /^(dr|mr|mrs|ms|miss|prof|engr|sir|madam)\b\.?\s*/;
  function plainName(n) {
    let s = String(n || "").toLowerCase().replace(/[.,]/g, " ").replace(/\s+/g, " ").trim();
    while (TITLES.test(s)) s = s.replace(TITLES, "").trim();
    return s;
  }

  async function staffAccounts() {
    const all = [];
    for (const role of ["teacher", "hod", "coordinator"]) {
      for (let skip = 0; ; skip += 200) {
        const page = await api.request("GET", "/api/admin/users", { query: { role, skip, limit: 200 } });
        all.push(...page);
        if (page.length < 200) break;
      }
    }
    return all;
  }

  async function loadMismatches() {
    const table = $("adMismatchTable");
    TT.clear(table);
    let teachers, users;
    try {
      [teachers, users] = await Promise.all([api.request("GET", "/api/teachers"), staffAccounts()]);
    } catch (err) {
      $("adMismatchMsg").textContent = "Could not check the links: " + err.message;
      $("adMismatchMsg").className = "form-msg error";
      return;
    }
    const teacherById = {};
    teachers.forEach((t) => { teacherById[t.id] = t; });
    const rows = users.filter((u) => u.teacher_id != null && teacherById[u.teacher_id]
      && plainName(u.name) !== plainName(teacherById[u.teacher_id].name));

    $("adMismatchEmpty").hidden = rows.length > 0;
    table.parentElement.hidden = rows.length === 0;
    if (!rows.length) return;
    table.appendChild(TT.el("thead", {}, [TT.el("tr", {}, [
      TT.el("th", { text: "Account" }), TT.el("th", { text: "Login ID" }), TT.el("th", { text: "Linked to teacher" }),
      TT.el("th", { text: "Department" }), TT.el("th", { text: "" })
    ])]));
    const body = TT.el("tbody");
    rows.forEach((u) => {
      const t = teacherById[u.teacher_id];
      body.appendChild(TT.el("tr", {}, [
        TT.el("td", {}, [TT.el("strong", { text: "\u26a0 " + u.name })]),
        TT.el("td", { text: u.identifier }),
        TT.el("td", { text: t.name }),
        TT.el("td", { text: deptName[u.department_id] || "-" }),
        TT.el("td", {}, [TT.el("a", { className: "btn small solid", text: "Fix on Department", attrs: { href: "department.html" } })])
      ]));
    });
    table.appendChild(body);
  }
  loadMismatches();

  // 5. Overview
  async function countUsers(role) {
    let n = 0;
    for (let skip = 0; ; skip += 200) {
      const page = await api.request("GET", "/api/admin/users", { query: { role, skip, limit: 200 } });
      n += page.length;
      if (page.length < 200) return n;
    }
  }

  function weekBounds() {   // Monday 00:00 to next Monday, local time
    const now = new Date();
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - ((now.getDay() + 6) % 7));
    const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 7);
    return [start, end];
  }

  const STATS = [
    { label: "Departments", href: "department.html",
      count: async () => (await api.request("GET", "/api/departments")).length },
    { label: "Teachers and staff", href: "department.html",
      count: async () => (await Promise.all(["teacher", "hod", "coordinator"].map(countUsers))).reduce((a, b) => a + b, 0) },
    { label: "Students", href: "../admin-students.html",
      count: () => countUsers("student") },
    { label: "Classes a week", href: "dept-timetable.html",
      count: async () => {
        const rows = await api.request("GET", "/api/timetable", { query: { limit: 2000 } });
        return rows.length >= 2000 ? "2000+" : rows.length;
      } },
    { label: "Swap requests waiting", href: "swap-approvals.html",
      count: async () => (await api.request("GET", "/api/swap-requests")).length },
    { label: "Makeup classes this week", href: "dept-timetable.html",
      count: async () => {
        const [start, end] = weekBounds();
        return (await api.request("GET", "/api/makeup")).filter((m) => {
          const d = new Date(m.class_date + "T00:00:00");
          return d >= start && d < end;
        }).length;
      } },
    { label: "Teachers without an account", href: "#adUnlinked",
      count: async () => (await api.request("GET", "/api/teachers", { query: { unlinked: "true" } })).length }
  ];

  function loadStats() {
    const box = $("adStats");
    TT.clear(box);
    STATS.forEach((st) => {
      const num = TT.el("span", { className: "ad-stat-num", text: "…" });
      box.appendChild(TT.el("a", { className: "ad-stat", attrs: { href: st.href } }, [
        num, TT.el("span", { className: "ad-stat-label", text: st.label })
      ]));
      st.count().then((n) => { num.textContent = String(n); })
        .catch(() => { num.textContent = "-"; num.title = "Could not load this number"; });
    });
  }
  loadStats();

  // 6. Setup checklist
  async function loadChecklist() {
    const list = $("adChecklist");
    TT.clear(list);
    let rooms, teachers, courses, sections, classes;
    try {
      [rooms, teachers, courses, sections, classes] = await Promise.all([
        api.request("GET", "/api/rooms"),
        api.request("GET", "/api/teachers"),
        api.request("GET", "/api/courses"),
        api.request("GET", "/api/sections"),
        api.request("GET", "/api/timetable", { query: { limit: 1 } })
      ]);
    } catch (err) {
      list.appendChild(TT.el("li", { className: "ad-check todo", text: "Could not check the setup: " + err.message }));
      return;
    }
    const noSeats = rooms.filter((r) => !r.capacity);
    const unlinked = teachers.filter((t) => t.user_id == null);
    const plural = (n, one, many) => n + " " + (n === 1 ? one : many);
    const steps = [
      { done: rooms.length > 0, text: "Rooms uploaded",
        left: "No rooms yet: upload a rooms list or the timetable.", href: "department.html#uploads" },
      { done: rooms.length > 0 && noSeats.length === 0, text: "Every room has a seat count",
        left: plural(noSeats.length, "room has", "rooms have") + " no seat count: makeup classes can't use them.", href: "department.html#rooms" },
      { done: teachers.length > 0, text: "Teachers uploaded",
        left: "No teachers yet: upload a teachers list or the timetable.", href: "department.html#uploads" },
      { done: courses.length > 0 && sections.length > 0, text: "Courses and sections uploaded",
        left: (courses.length ? "" : "No courses yet. ") + (sections.length ? "" : "No sections yet. ") + "Upload them or the timetable.", href: "department.html#uploads" },
      { done: classes.length > 0, text: "Timetable uploaded",
        left: "No classes yet: upload the timetable.", href: "department.html#uploads" },
      { done: teachers.length > 0 && unlinked.length === 0, text: "Every teacher has an account",
        left: plural(unlinked.length, "teacher has", "teachers have") + " no account yet.", href: "#adUnlinked" }
    ];
    steps.forEach((st) => {
      const li = TT.el("li", { className: "ad-check " + (st.done ? "done" : "todo") }, [
        TT.el("span", { className: "ad-check-mark", text: st.done ? "\u2713" : "!", attrs: { "aria-hidden": "true" } }),
        TT.el("span", { className: "ad-check-text" }, [
          TT.el("strong", { text: st.text }),
          st.done ? null : TT.el("span", { text: " · " + st.left + " " }),
          st.done ? null : TT.el("a", { text: "Fix it", attrs: { href: st.href } })
        ])
      ]);
      li.setAttribute("aria-label", st.text + (st.done ? ": done" : ": not done. " + st.left));
      list.appendChild(li);
    });
  }
  loadChecklist();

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
      let text = "Account created: " + user.name + " (" + user.role + "), login ID " + user.identifier + ".";
      if (linkTo) {
        try {
          await api.request("PUT", "/api/admin/users/" + user.id, { body: { teacher_id: linkTo.id } });
          text += " Linked to " + linkTo.name + "'s classes.";
        } catch (err) {
          text += " Not linked to " + linkTo.name + ": " + err.message + " (link it on Department > Staff).";
        }
        linkTo = null;
        loadUnlinked();
        loadMismatches();
      }
      say(text, "ok");
      form.reset();
      loadStats();
      loadChecklist();
    } catch (err) {
      say("Not created: " + err.message, "error");
    } finally {
      $("adCreate").disabled = false;
    }
  });
})();
