/* ==========================================================================
   tt-department.js  -  department.html: "My Department" (decided 3 Dec).

   One department, five tabs:
     Staff    coordinators and admins only (backend RoleChange):
              GET /api/admin/users?role=&department_id=   the department's staff
              GET /api/teachers?department_id=            its teacher records
              PUT /api/admin/users/{id}  {teacher_id}     link a record (their classes)
                                         {role: "hod"}    one HOD per department
                                         {role: "teacher"}   (these two: admins only
                                                     in the page; a coordinator gets
                                                     no Make HOD or Back to teacher)
                                         {name}  a corrected name (someone
                                                     signed up as "-1"); the
                                                     server checks it
                                         {role: "coordinator"}  a coordinator hands
                                                     over (and is a teacher after);
                                                     an admin appoints one
     Uploads  POST /api/timetable/import                  the week's classes
              POST /api/departments/{id}/import/{kind}    teachers, courses,
                                                          sections, rooms lists
              Always "Check file" first (dry_run=true: a report, nothing saved),
              then "Save" sends the same file with dry_run=false.
              "Replace" (timetable only, replace=true): a new version of the
              timetable. The department's classes now loaded, and the swap
              requests about them, are removed in the same transaction as the
              load; the check says how many (entries_to_remove), and Save asks
              first. One class is changed on the Department Timetable page.
     Rooms    GET /api/rooms?department_id=   the department's rooms + shared ones
              POST /api/rooms (an admin only: the Add a room form),
              PUT /api/rooms/{id}   own rooms (an admin: all). A coordinator's
              rooms come from a rooms or timetable upload.
     Sections GET /api/sections?department_id=, PUT /api/sections/{id}
              {student_count}: makeup classes pick rooms by it, and a
              section made by a timetable upload has none
              Sections lists only what the department's current timetable
              uses (GET /api/timetable?department_id=), and Rooms lists that
              first and folds the rest away. A Replace upload removes the old
              classes but keeps old sections and rooms in the database:
              students, signups and makeup classes may still point at an old
              section (deleting one would clear or delete those), and any room
              can still be booked for a makeup class, so its capacity is still
              set here.
     Events   GET /api/events?department_id=  the department's + university-wide
              POST, PUT, DELETE /api/events/{id}     own events (an admin: all)

   HODs and coordinators see their own department; admins pick one. Which
   tabs show is only about what is shown: the backend checks every request
   (403), and that is what protects the data. Text from the server goes in
   with textContent only (TT.el), never innerHTML.
   ========================================================================== */
(async function () {
  "use strict";

  const C = window.TT_CONFIG;
  const api = window.TTApi;
  const el = TT.el;
  const $ = (id) => document.getElementById(id);

  const me = await TT.init({ allowed: ["coordinator", "admin"] });   // not the HOD since 18 Dec (Q7, web_hod.docx)
  if (!me) return;

  const isAdmin = me.role === "admin";
  const MAX = TT_CONFIG.MAX_SEATS;   // the largest room or section: 60
  const runsStaff = me.role === "coordinator" || isAdmin;   // the users screen is theirs
  if (runsStaff && !isAdmin) {
    $("dpStaffHint").textContent = "Teachers join by signing up with their NUML email. Link each one to their " +
      "teacher record so their classes show up. The department's HOD is set by an admin.";
  }

  const TYPE_LABEL = { deadline: "Deadline", event: "Event", holiday: "Holiday", department: "Department activity" };

  const UPLOAD_HINT = {
    timetable: "The classes of the week, as your department publishes them: sections, days, times, courses, teachers " +
      "and rooms. Classes already loaded are kept (tick Replace for a new version of the timetable). New sections, courses, teachers and rooms are added; new rooms " +
      "have no capacity yet, so set it under Rooms.",
    teachers: "Columns: name (or teacher), and email (their name@numl.edu.pk). With the email, their account is linked " +
      "to their record as soon as they sign up, or now if they already have.",
    courses: "Columns: code and title, plus credit hours and lab (yes or no) if you have them.",
    sections: "Columns: section (its name), plus semester and students (how many). The student count lets makeup " +
      "classes pick rooms that are big enough.",
    rooms: "Columns: room (its name), plus capacity, type (lab or lecture) and building. A shared room can only be " +
      "given to a department by an admin."
  };
  /* "Download template": a small CSV per kind, with the column names the
     backend reads (TimetableParser::HEADER_ALIASES, DepartmentImport::COLUMNS)
     and example rows. Excel opens it; the example rows are replaced. */
  const TEMPLATES = {
    timetable: [
      ["Section", "Day", "Start", "End", "Course Code", "Course", "Teacher", "Room"],
      ["BSSE-5A", "Monday", "08:00", "09:30", "SE-311", "Software Design and Architecture", "Dr. Ahmed Raza", "R-101"],
      ["BSSE-5A", "Monday", "09:30", "11:00", "SE-314", "Database Systems", "Mr. Bilal Ahmed", "R-201"],
      ["BSSE-5B", "Tuesday", "15:30", "17:00", "SE-315", "Software Requirements Engineering", "Ms. Sara Khan", "R-102"]
    ],
    teachers: [
      ["Name", "Email"],
      ["Dr. Ahmed Raza", "ahmed.raza@numl.edu.pk"],
      ["Mr. Bilal Ahmed", "bilal.ahmed@numl.edu.pk"]
    ],
    courses: [
      ["Code", "Title", "Credit Hours", "Lab"],
      ["SE-311", "Software Design and Architecture", "3", "no"],
      ["SE-313", "Operating Systems Lab", "1", "yes"]
    ],
    sections: [
      ["Section", "Semester", "Students"],
      ["BSSE-5A", "5", "45"],
      ["BSSE-5B", "5", "40"]
    ],
    rooms: [
      ["Room", "Capacity", "Type", "Building"],
      ["R-101", "50", "lecture", "Block A"],
      ["Lab-1", "40", "lab", "Block B"]
    ]
  };

  function templateCsv(kind) {
    const cell = (v) => (/[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v);
    return TEMPLATES[kind].map((row) => row.map(cell).join(",")).join("\r\n") + "\r\n";
  }

  const LIST_NOTE = " The header can be in any row near the top and the columns in any order; other columns are " +
    "ignored. An empty cell never clears a value.";

  let dept = null;
  let checkedFile = null;   // the file that passed "Check file", for Save
  let checkedFor = null;    // what that check was for: {kind, deptId, replace, file}; Save only sends exactly this
  let checkedRemoves = 0;   // with Replace: how many classes that check said would go
  let uploadRun = 0;        // bumped by every check, save and reset: a late answer to an older one is dropped
  let editing = null;       // the event being edited, or null

  /* ---- Small helpers ---------------------------------------------------- */
  const msg = (id, text, kind) => TT.showMsg($(id), text, kind);
  const fail = (id, err) => TT.showError($(id), err);
  const cell = (text) => el("td", { text: text == null || text === "" ? "—" : String(text) });
  const headRow = (labels) => el("thead", {}, [el("tr", {}, labels.map((l) => el("th", { text: l, attrs: { scope: "col" } })))]);
  const plural = (n, one, many) => n + " " + (n === 1 ? one : (many || one + "s"));
  const columnLabel = (key) => { const s = String(key).replace(/_/g, " "); return s.charAt(0).toUpperCase() + s.slice(1); };

  function button(text, onClick, solid) {
    const b = el("button", { className: "btn small " + (solid ? "solid" : "dark"), text, attrs: { type: "button" } });
    b.addEventListener("click", onClick);
    return b;
  }

  function option(value, text, selected) {
    const o = el("option", { text, attrs: { value } });
    if (selected) o.selected = true;
    return o;
  }

  function table(heads, rows) {
    return el("div", { className: "dp-table-wrap" }, [el("table", { className: "dp-table" }, [
      headRow(heads),
      el("tbody", {}, rows.map((r) => el("tr", {}, r.map((v) => cell(v)))))
    ])]);
  }

  function stop(text) {
    const n = $("dpNotice");
    n.hidden = false;
    n.textContent = text;
    $("dpTabs").hidden = true;
    document.querySelectorAll(".dp-panel").forEach((p) => { p.hidden = true; });
    $("dpPick").hidden = true;
  }

  // Mock mode has no users screen, uploads or room changes: say so instead of failing piece by piece.
  if (api.isMock) {
    stop("Demo mode: this page needs the real backend (staff, uploads and rooms are not in the sample data). " +
      "Set API_BASE in js/timetable/tt-config.js.");
    return;
  }

  /* ---- Tabs --------------------------------------------------------------- */
  const tabs = Array.from(document.querySelectorAll(".dp-tab"));
  if (!runsStaff) $("dpTabStaff").hidden = true;

  function openTab(panelId) {
    tabs.forEach((t) => {
      const on = t.dataset.panel === panelId;
      t.classList.toggle("active", on);
      t.setAttribute("aria-selected", on ? "true" : "false");
      t.tabIndex = on ? 0 : -1;   // one tab stop for the row; arrows move inside it
      $(t.dataset.panel).hidden = !on;
    });
  }
  tabs.forEach((t) => t.addEventListener("click", () => openTab(t.dataset.panel)));

  // Left/Right (wrapping), Home and End move between the visible tabs and open them.
  $("dpTabs").addEventListener("keydown", (event) => {
    const shown = tabs.filter((t) => !t.hidden);
    const at = shown.indexOf(document.activeElement);
    if (at === -1) return;
    const to = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: shown.length - 1 }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    const tab = shown[(to + shown.length) % shown.length];
    openTab(tab.dataset.panel);
    tab.focus();
  });

  /* ---- Which department --------------------------------------------------- */
  let departments;
  try {
    departments = await api.request("GET", "/api/departments");
  } catch (err) {
    stop("Could not load the departments: " + err.message);
    return;
  }

  if (isAdmin) {
    if (!departments.length) { stop("There are no departments yet. Upload a timetable first, or add one through /docs."); return; }
    const pick = $("dpDept");
    departments.forEach((d) => pick.appendChild(option(String(d.id), d.name + " (" + d.code + ")")));
    const asked = Number(new URLSearchParams(window.location.search).get("department"));
    dept = departments.find((d) => d.id === asked) || departments[0];
    pick.value = String(dept.id);
    $("dpPick").hidden = false;
    $("dpEvWideLabel").hidden = false;
    pick.addEventListener("change", () => {
      dept = departments.find((d) => d.id === Number(pick.value));
      loadAll();
    });
  } else {
    dept = departments.find((d) => d.id === me.department_id) || null;
    if (!dept) { stop("Your account has no department yet. Ask an admin to set it."); return; }
  }

  const hash = window.location.hash.replace("#", "");
  const fromHash = { staff: "dpStaff", uploads: "dpUploads", rooms: "dpRooms", sections: "dpSections", events: "dpEvents" }[hash];
  openTab(fromHash && (fromHash !== "dpStaff" || runsStaff) ? fromHash : (runsStaff ? "dpStaff" : "dpUploads"));

  function loadAll() {
    const title = (isAdmin ? "Department: " : "My Department: ") + dept.name + " (" + dept.code + ")";
    $("dpTitle").textContent = title;
    document.title = title + " | NUML Timetable Automation";
    resetUpload();
    cancelEdit();
    return Promise.all([loadStaff(), loadRooms(), loadSections(), loadEvents()]);
  }

  /* ---- Staff (coordinators and admins) ------------------------------------ */
  async function loadStaff() {
    if (!runsStaff) return;
    const tableEl = $("dpStaffTable");
    const forDept = dept;
    TT.clear(tableEl);
    msg("dpStaffMsg", "Loading…");
    let users;
    let records;
    try {
      const byRole = (role) => api.request("GET", "/api/admin/users", { query: { role, department_id: forDept.id, limit: 200 } });
      const [coordinators, hods, teachers, recs] = await Promise.all([
        byRole("coordinator"), byRole("hod"), byRole("teacher"),
        api.request("GET", "/api/teachers", { query: { department_id: forDept.id } })
      ]);
      users = coordinators.concat(hods, teachers);
      records = recs;
    } catch (err) {
      if (forDept === dept) fail("dpStaffMsg", err);
      return;
    }
    if (forDept !== dept) return;   // an admin picked another department meanwhile

    const hod = users.find((u) => u.role === "hod") || null;
    const coordinator = users.find((u) => u.role === "coordinator") || null;
    const unlinked = records.filter((r) => r.user_id == null).length;
    msg("dpStaffMsg", "HOD: " + (hod ? hod.name : "none yet") + " · Coordinator: " + (coordinator ? coordinator.name : "none yet") +
      " · " + (unlinked === 1 ? "1 teacher record is" : unlinked + " teacher records are") + " not linked to an account." +
      // Said here too, not only in the disabled buttons' tooltips, which phones never show.
      // Only an admin changes a HOD (or a coordinator back to teacher), so only an admin is told how.
      (isAdmin && (hod || coordinator) ? " One HOD and one coordinator per department: to give the role to someone else, " +
        "change the current one back to teacher first." : ""));
    $("dpStaffEmpty").hidden = users.length > 0;
    if (!users.length) return;

    tableEl.appendChild(headRow(["Name", "Logs in with", "Role", "Teacher record (their classes)", ""]));
    tableEl.appendChild(el("tbody", {}, users.map((u) => staffRow(u, records, hod, coordinator))));
  }

  function staffRow(u, records, hod, coordinator) {
    const linked = records.find((r) => r.user_id === u.id) || null;
    const select = el("select", { attrs: { "aria-label": "Teacher record of " + u.name } }, [option("", "Not linked", !linked)]);
    records.filter((r) => r.user_id == null || r.user_id === u.id)
      .forEach((r) => select.appendChild(option(String(r.id), r.name, linked && r.id === linked.id)));
    select.addEventListener("change", () => {
      const chosen = select.selectedOptions[0];
      changeUser(u, { teacher_id: select.value ? Number(select.value) : null },
        select.value ? u.name + " is linked to the record " + chosen.textContent + "." : u.name + " is no longer linked to a record.");
    });

    const actions = el("td", { className: "dp-row-actions" });
    if (u.id === me.id) {
      actions.appendChild(el("span", { className: "dp-you", text: "You" }));
    } else if (u.role === "teacher") {
      // The HOD is set by an admin only (a coordinator can't turn a HOD back to a teacher either).
      if (isAdmin) {
        const makeHod = button("Make HOD", () => changeUser(u, { role: "hod" }, u.name + " is now the HOD of " + dept.code + "."));
        if (hod) {
          makeHod.disabled = true;
          makeHod.title = dept.code + " already has a HOD (" + hod.name + "). Change them back to teacher first.";
        }
        actions.appendChild(makeHod);
      }
      if (me.role === "coordinator") {
        actions.appendChild(button("Hand over coordinator", () => handOver(u)));
      } else if (isAdmin) {
        const make = button("Make coordinator", () => changeUser(u, { role: "coordinator" }, u.name + " is now the coordinator of " + dept.code + "."));
        if (coordinator) {
          make.disabled = true;
          make.title = dept.code + " already has a coordinator (" + coordinator.name + "). Change them back to teacher first.";
        }
        actions.appendChild(make);
      }
    } else if (isAdmin) {
      // the HOD or the coordinator, for an admin. A coordinator gets no button on a HOD.
      actions.appendChild(button("Back to teacher", () => changeUser(u, { role: "teacher" }, u.name + " is a teacher again.")));
    }

    const nameCell = el("td", {}, [el("strong", { text: u.name })]);
    if (u.id !== me.id) {
      const rename = button("Rename", () => renameUser(u));
      rename.classList.add("dp-rename");
      rename.setAttribute("aria-label", "Rename " + u.name);
      nameCell.appendChild(rename);
    }
    return el("tr", {}, [
      nameCell,
      cell(u.email || u.identifier),
      el("td", {}, [el("span", { className: "dp-role " + u.role, text: TT.ROLE_LABEL[u.role] || u.role })]),
      el("td", {}, [select]),
      actions
    ]);
  }

  /* A name typed wrong at signup ("-1"): the email beside it says who it is.
     The server checks the new name (two letters or more, no numbers). */
  function renameUser(u) {
    const typed = window.prompt("New name for " + (u.email || u.identifier) + ":", u.name);
    if (typed == null) return;   // cancelled
    const name = typed.trim();
    if (!name || name === u.name) return;
    changeUser(u, { name }, u.name + " is now called " + name + ".");
  }

  async function changeUser(u, body, done) {
    msg("dpStaffMsg", "Saving…");
    let saved;
    try {
      saved = await api.request("PUT", "/api/admin/users/" + u.id, { body });
    } catch (err) {
      await loadStaff();          // puts back what is really saved (a select may show the refused choice)
      fail("dpStaffMsg", err);    // 409 "SE already has a HOD (...)" and the like
      return;
    }
    await loadStaff();
    // A server without renaming answers OK and keeps the old name: say so, not "is now called".
    if (body.name && saved && saved.name !== body.name) {
      msg("dpStaffMsg", "The name was not changed: the server can't rename accounts yet. It still says " + saved.name + ".", "error");
      return;
    }
    msg("dpStaffMsg", done, "ok");
  }

  /* A coordinator who makes someone else coordinator is a teacher from then on
     (one step on the server), so this page is no longer theirs. */
  async function handOver(u) {
    if (!window.confirm("Make " + u.name + " the coordinator of " + dept.code + "?\n\n" +
      "You will become a teacher straight away and can no longer open this page. Only the new " +
      "coordinator or an admin can make you coordinator again.")) return;
    msg("dpStaffMsg", "Handing over…");
    try {
      await api.request("PUT", "/api/admin/users/" + u.id, { body: { role: "coordinator" } });
    } catch (err) {
      fail("dpStaffMsg", err);
      return;
    }
    stop("Done: " + u.name + " is the coordinator of " + dept.code + " now, and you are a teacher. Opening your timetable…");
    setTimeout(() => window.location.replace(C.START_PAGE.teacher), 2500);
  }

  /* ---- Uploads ------------------------------------------------------------- */
  function showKindHint() {
    const kind = $("dpKind").value;
    $("dpKindHint").textContent = UPLOAD_HINT[kind] + (kind === "timetable" ? "" : LIST_NOTE);
    const link = $("dpTemplate");
    link.href = "data:text/csv;charset=utf-8," + encodeURIComponent("\ufeff" + templateCsv(kind));
    link.download = kind + "-template.csv";
    link.textContent = "Download " + $("dpKind").selectedOptions[0].textContent.replace(/ \(.*\)$/, "").toLowerCase() + " template";
    $("dpReplaceLabel").hidden = kind !== "timetable";
    if (kind !== "timetable") $("dpReplace").checked = false;
  }

  /* What is chosen on screen right now. Save is only allowed for a check made for exactly this. */
  function currentChoice() {
    const f = $("dpFile").files[0] || null;
    return {
      kind: $("dpKind").value,
      deptId: dept ? dept.id : null,
      replace: $("dpKind").value === "timetable" && $("dpReplace").checked,
      file: f
    };
  }

  /* The same File object, and the same name, size and last-modified time: a file that was
     picked again or changed on disk after the check is not the file that was checked. */
  function sameChoice(a, b) {
    if (!a || !b || !a.file || !b.file) return false;
    return a.kind === b.kind && a.deptId === b.deptId && a.replace === b.replace &&
      a.file === b.file && a.file.name === b.file.name && a.file.size === b.file.size &&
      a.file.lastModified === b.file.lastModified;
  }

  /* A new file, kind or department: the last check no longer applies. The old report is
     cleared and Save stays off until "Check file" has succeeded again for what is chosen now.
     `why` is shown only when there was a check to throw away (a first pick says nothing). */
  function resetUpload(why) {
    const hadCheck = checkedFor !== null || $("dpReport").childNodes.length > 0;
    uploadRun++;
    checkedFile = null;
    checkedFor = null;
    $("dpSave").disabled = true;
    $("dpCheck").disabled = false;
    TT.clear($("dpReport"));
    msg("dpUploadMsg", hadCheck && typeof why === "string" ? why : "");
  }

  const CHANGED = " Click Check file again before saving.";
  $("dpKind").addEventListener("change", () => {
    showKindHint();
    resetUpload("The category changed, so the last check no longer applies." + CHANGED);
  });
  $("dpFile").addEventListener("change", () => resetUpload("The file changed, so the last check no longer applies." + CHANGED));
  // the check's report depends on it
  $("dpReplace").addEventListener("change", () => resetUpload("The Replace option changed, so the last check no longer applies." + CHANGED));
  $("dpUploadForm").addEventListener("submit", (event) => { event.preventDefault(); upload(true); });
  $("dpSave").addEventListener("click", () => upload(false));
  showKindHint();

  /* While a check or save runs, the file, kind and department can't change, so its
     answer always belongs to what is on screen (Amna's review of #141). */
  function lockUpload(on) {
    ["dpKind", "dpFile", "dpDept", "dpReplace"].forEach((id) => { $(id).disabled = on; });
  }

  async function upload(dryRun) {
    const now = currentChoice();
    if (!dryRun && !sameChoice(checkedFor, now)) {
      // Save must never send something that was not checked: whatever changed since, check again.
      resetUpload();
      msg("dpUploadMsg", "The category, file or department is not the one that was checked." + CHANGED, "error");
      return;
    }
    const kind = dryRun ? now.kind : checkedFor.kind;
    const file = dryRun ? now.file : checkedFor.file;
    if (!file) {
      msg("dpUploadMsg", "Choose a file first.", "error");
      return;
    }
    if (dryRun) {
      // A new check starts from nothing: the old preview and its Save are gone before the answer comes.
      checkedFile = null;
      checkedFor = null;
      TT.clear($("dpReport"));
    }
    const replace = dryRun ? now.replace : checkedFor.replace;
    if (!dryRun && replace && !window.confirm("Replace " + dept.code + "'s timetable? The " + checkedRemoves +
      " classes now in it are removed (and the swap requests about them), then the " +
      "classes in " + file.name + " are loaded. Teachers and students see the new timetable at once.")) {
      return;
    }
    const form = new FormData();
    form.append("file", file, file.name);
    form.append("dry_run", dryRun ? "true" : "false");
    let path = "/api/departments/" + dept.id + "/import/" + kind;
    if (kind === "timetable") {
      form.append("department_code", dept.code);
      if (replace) form.append("replace", "true");
      path = "/api/timetable/import";
    }

    // Named in the messages, so a save always says what it saved and where.
    const what = file.name + " (" + $("dpKind").selectedOptions[0].textContent + ") for " + dept.name + " (" + dept.code + ")";
    const run = ++uploadRun;
    $("dpCheck").disabled = true;
    $("dpSave").disabled = true;
    lockUpload(true);
    msg("dpUploadMsg", dryRun ? "Reading the file…" : "Saving " + what + "…");
    let report;
    try {
      report = await api.request("POST", path, { body: form, timeoutMs: 120000 });   // a big PDF takes a while
    } catch (err) {
      lockUpload(false);
      if (run !== uploadRun) return;   // (the controls are locked, so this is only a safety net)
      if (dryRun) {
        fail("dpUploadMsg", err);
      } else if (err.status === 0 || err.status >= 502) {
        // No answer (timeout, network) or a gateway error: the server may have saved it
        // anyway. Saving the same file again adds nothing twice: rows are matched, and
        // classes already there are skipped (with Replace, it is replaced again: the same result).
        fail("dpUploadMsg", { message: "Saving " + what + " may or may not have finished: " + err.message +
          " Save again to make sure; nothing is added twice." });
      } else {
        fail("dpUploadMsg", { message: "Not saved: " + what + ". " + err.message });
      }
      $("dpCheck").disabled = false;
      if (dryRun) { checkedFile = null; checkedFor = null; }   // a failed check leaves nothing to save
      $("dpSave").disabled = dryRun || !checkedFile;   // a failed save may be tried again
      return;
    }
    lockUpload(false);
    // A check for a file, kind or department that is no longer chosen must not
    // open Save. A save that finished still happened: its report is shown.
    if (dryRun && run !== uploadRun) return;
    $("dpCheck").disabled = false;
    renderReport(kind, report);

    if (dryRun) {
      // A backend without Replace (FastAPI) doesn't answer "replace": saving would only add.
      if (replace && report.replace !== true) {
        checkedFile = null;
        checkedFor = null;
        msg("dpUploadMsg", "This server can't replace a timetable, only add to it. Untick Replace, or remove the " +
          "old classes on the Department Timetable page.", "error");
        return;
      }
      const savable = kind === "timetable" ? report.rows_valid > 0 : report.created + report.updated > 0;
      checkedFile = savable ? file : null;
      checkedFor = savable ? now : null;
      checkedRemoves = replace ? report.entries_to_remove : 0;
      $("dpSave").disabled = !savable;
      msg("dpUploadMsg", savable ? "Nothing is saved yet. Read the report below, then click Save."
        : (replace ? "No class in this file can be loaded, so nothing would be replaced." : "There is nothing new to save from this file."),
        savable ? "" : "error");
    } else {
      checkedFile = null;
      checkedFor = null;   // saved: another save needs a new check
      msg("dpUploadMsg", "Saved " + what + ".", "ok");
      if (kind === "timetable") useCache = null;   // the classes changed: work out again what they use
      if (kind === "rooms" || kind === "timetable") loadRooms();
      if (kind === "sections" || kind === "timetable") loadSections();
      if (kind === "teachers" || kind === "timetable") loadStaff();
    }
  }

  function renderReport(kind, r) {
    const box = $("dpReport");
    TT.clear(box);
    const lines = [];
    if (kind === "timetable") {
      lines.push(r.rows_valid + " of " + r.rows_parsed + " classes can be loaded" +
        (r.sheets_read && r.sheets_read.length ? ", from " + r.sheets_read.length + " sheet" + (r.sheets_read.length === 1 ? "" : "s") : "") + ".");
      if (r.replace && r.dry_run) {
        lines.push("Replace: saving first removes the " + r.entries_to_remove + " classes now in " + dept.code +
          "'s timetable, and the swap requests about them. Classes this file doesn't have are gone after that.");
        // A server that cleans up after a replace lists the sections that go (an older one sends nothing).
        const gone = r.sections_to_remove || [];
        if (gone.length) {
          lines.push("Sections not in this file are removed too (" + plural(gone.length, "section") + "): " + gone.join(", ") + "." +
            (r.students_to_reassign ? " " + plural(r.students_to_reassign, "student") + " in them will be asked to pick their section again." : ""));
        }
        if (Array.isArray(r.sections_to_remove)) {
          lines.push("Courses, teachers and rooms the new timetable doesn't use are removed too, unless a makeup, " +
            "an archive upload or an account still needs them.");
        }
      } else if (r.replace) {
        lines.push("Replaced: " + r.entries_removed + " old classes removed" +
          (r.swaps_removed ? ", with " + r.swaps_removed + " swap request" + (r.swaps_removed === 1 ? "" : "s") + " about them" : "") + ".");
        const cleaned = [
          [r.sections_removed, "section"], [r.courses_removed, "course"], [r.teachers_removed, "teacher"],
          [r.rooms_removed, "room"], [r.makeups_removed, "makeup class", "makeup classes"]
        ].filter(([n]) => n > 0).map(([n, one, many]) => plural(n, one, many));
        if (cleaned.length) lines.push("No longer used, so removed: " + cleaned.join(", ") + ".");
        if (r.students_unassigned) {
          lines.push(plural(r.students_unassigned, "student") + (r.students_unassigned === 1 ? " was" : " were") + " in a removed section; they will be asked to pick their section again.");
        }
      }
      if (!r.dry_run) {
        const rooms = r.rooms_created || [];
        lines.push(r.entries_created + " classes added, " + r.entries_skipped_existing + " were already there. New: " +
          r.sections_created + " sections, " + r.courses_created + " courses, " + r.teachers_created + " teachers, " +
          rooms.length + " rooms" + (rooms.length ? " (" + rooms.join(", ") + ": set their capacity under Rooms)" : "") + ".");
      }
    } else {
      lines.push(r.rows_read + " rows read: " + r.created + " new, " + r.updated + " changed, " + r.unchanged + " unchanged" +
        (kind === "teachers" ? ", " + r.linked + " accounts linked" : "") + (r.dry_run ? " (when you save)." : "."));
    }
    if (r.sheets_skipped && r.sheets_skipped.length) {
      lines.push("Skipped, no header found: " + r.sheets_skipped.join(", ") + ".");
    }

    const card = el("section", { className: "tt-card dp-report", attrs: { id: "dpReportCard" } },
      [el("h2", { text: r.dry_run ? "Check: nothing saved yet" : "Saved" })].concat(lines.map((t) => el("p", { text: t }))));
    // Things to know before saving that skip nothing (#137: a shared room changing hands)
    const notes = r.notes || [];
    if (notes.length) {
      card.appendChild(el("h3", { text: "Before you save" }));
      card.appendChild(el("ul", { className: "dp-notes" }, notes.map((n) => el("li", { text: n }))));
    }
    const issues = r.issues || [];
    if (issues.length) {
      card.appendChild(el("h3", { text: issues.length + (issues.length === 1 ? " problem" : " problems") + " (those rows are skipped)" }));
      card.appendChild(table(["Sheet", "Row", "Problem"],
        issues.map((i) => [i.sheet, i.row, i.message + (i.level === "warning" ? " (kept anyway)" : "")])));
    }
    const preview = r.preview || [];
    if (preview.length) {
      const cols = Object.keys(preview[0]);
      card.appendChild(el("h3", { text: "First rows as read" }));
      card.appendChild(table(cols.map(columnLabel), preview.map((row) => cols.map((c) => row[c]))));
    }
    box.appendChild(card);
  }

  /* ---- What the current timetable uses (Rooms and Sections tabs) ---------- */
  let useCache = null;   // {deptId, promise}: one fetch for both tabs; cleared by a timetable upload

  /* The sections and rooms of the department's classes. Null when the
     department has no classes, or the list can't be read: then nothing is
     folded away. */
  function timetableUse(forDept) {
    if (useCache && useCache.deptId === forDept.id) return useCache.promise;
    const promise = (async () => {
      const sections = new Set();
      const rooms = new Set();
      const PAGE = 2000;   // the API's largest page
      for (let skip = 0; ; skip += PAGE) {
        const page = await api.request("GET", "/api/timetable", { query: { department_id: forDept.id, limit: PAGE, skip } });
        page.forEach((e) => {
          sections.add(e.section_id);
          if (e.room_id != null) rooms.add(e.room_id);
        });
        if (page.length < PAGE) break;
      }
      return sections.size ? { sections, rooms } : null;
    })().catch(() => null);
    useCache = { deptId: forDept.id, promise };
    return promise;
  }


  /* ---- Rooms --------------------------------------------------------------- */
  const typeLabel = (t) => (t === "lab" ? "Lab" : "Lecture room");

  async function loadRooms() {
    const tableEl = $("dpRoomsTable");
    const forDept = dept;
    TT.clear(tableEl);
    let rooms;
    try {
      rooms = await api.request("GET", "/api/rooms", { query: { department_id: forDept.id, limit: 500 } });
    } catch (err) {
      if (forDept === dept) fail("dpRoomsMsg", err);
      return;
    }
    if (forDept !== dept) return;   // another department was picked meanwhile
    const ownFirst = (r) => (r.department_id === dept.id ? 0 : 1);
    rooms.sort((a, b) => (ownFirst(a) - ownFirst(b)) || a.name.localeCompare(b.name));
    $("dpRoomsEmpty").hidden = rooms.length > 0;
    // One table of every room (Wajiha's coordinator changes, point 8): no folded
    // "not in the current timetable" part to show and hide.
    const fill = (t, rows) => {
      // "Belongs to" is an admin's column (Wajiha's coordinator changes, point 6): an upload
      // gives every room it names to the department, so a coordinator saw CS labs as "SE".
      // An admin keeps it, to see and fix that with Make shared / Give to.
      t.appendChild(headRow(["Room", "Capacity (seats)", "Type", "Building"].concat(isAdmin ? ["Belongs to"] : [], [""])));
      t.appendChild(el("tbody", {}, rows.map(roomRow)));
    };
    if (rooms.length) fill(tableEl, rooms);
  }

  function roomRow(r) {
    const own = r.department_id === dept.id;
    const belongs = own ? dept.code : "Shared";
    // Shared: every department may use it. An admin or a coordinator changes its seats,
    // type and building (Wajiha's point 7); a HOD only reads it, as the backend says.
    if (!own && !isAdmin && me.role !== "coordinator") {
      return el("tr", { className: "dp-shared" }, [
        el("td", {}, [el("strong", { text: r.name })]),
        cell(r.capacity == null ? "Unknown" : r.capacity), cell(typeLabel(r.room_type)), cell(r.building), cell("")
      ]);
    }
    const cap = el("input", { attrs: { type: "number", min: "1", max: String(MAX), placeholder: "Unknown",
      value: r.capacity == null ? "" : String(r.capacity), "aria-label": "Capacity of " + r.name } });
    const type = el("select", { attrs: { "aria-label": "Type of " + r.name } },
      [option("lecture", "Lecture room", r.room_type !== "lab"), option("lab", "Lab", r.room_type === "lab")]);
    const building = el("input", { attrs: { type: "text", maxlength: "50", value: r.building || "", "aria-label": "Building of " + r.name } });

    const actions = el("td", { className: "dp-row-actions" }, [button("Save", () => {
      const seats = cap.value.trim();
      // Saved only with both the seats and the building: a room half filled in is not saved.
      if (seats === "" || building.value.trim() === "") {
        msg("dpRoomsMsg", r.name + ": enter the capacity (seats) and the building, then Save.", "error");
        (seats === "" ? cap : building).focus();
        return;
      }
      if (seats !== "" && !/^\d+$/.test(seats)) {
        msg("dpRoomsMsg", "Capacity is a number of seats, 1 to " + MAX + ".", "error");
        return;
      }
      saveRoom(r, { capacity: seats === "" ? null : Number(seats), room_type: type.value, building: building.value.trim() || null },
        r.name + " saved.");
    }, true)]);
    if (isAdmin) {
      actions.appendChild(own
        ? button("Make shared", () => saveRoom(r, { department_id: null }, r.name + " is a shared room now."))
        : button("Give to " + dept.code, () => saveRoom(r, { department_id: dept.id }, r.name + " belongs to " + dept.code + " now.")));
    }
    return el("tr", {}, [
      el("td", {}, [el("strong", { text: r.name })]),
      el("td", {}, [cap]), el("td", {}, [type]), el("td", {}, [building])
    ].concat(isAdmin ? [cell(belongs)] : [], [actions]));
  }

  async function saveRoom(r, body, done) {
    msg("dpRoomsMsg", "Saving…");
    try {
      await api.request("PUT", "/api/rooms/" + r.id, { body });
    } catch (err) {
      fail("dpRoomsMsg", err);
      return;
    }
    await loadRooms();
    msg("dpRoomsMsg", done, "ok");
  }

  /* ---- Sections: student counts ------------------------------------------ */
  let sectionRows = [];   // [{section, input}] of the table on screen

  async function loadSections() {
    const tableEl = $("dpSectionsTable");
    const forDept = dept;
    TT.clear(tableEl);
    sectionRows = [];
    let all;
    let use;
    try {
      [all, use] = await Promise.all([
        api.request("GET", "/api/sections", { query: { department_id: forDept.id } }),
        timetableUse(forDept)
      ]);
    } catch (err) {
      if (forDept === dept) fail("dpSectionsMsg", err);
      return;
    }
    if (forDept !== dept) return;
    // Only the sections with classes: an old upload's section needs no count
    // (no makeup class is booked for it), so it is not shown at all.
    const sections = use ? all.filter((s) => use.sections.has(s.id)) : all;
    $("dpSectionsEmpty").hidden = sections.length > 0;
    $("dpSectionsSaveAll").hidden = sections.length === 0;
    const missing = sections.filter((s) => s.student_count == null).length;
    $("dpSectionsWarn").hidden = missing === 0;
    $("dpSectionsWarn").textContent = missing === sections.length
      ? "No section has a student count yet, so no makeup class can be booked. Type them below."
      : missing + " of " + sections.length + " sections have no student count: makeup classes can't be booked for them.";
    if (!sections.length) return;
    tableEl.appendChild(headRow(["Section", "Students", ""]));
    tableEl.appendChild(el("tbody", {}, sections.map(sectionRow)));
  }

  function sectionRow(s) {
    const input = el("input", { attrs: { type: "number", min: "1", max: String(MAX), placeholder: "Not set",
      value: s.student_count == null ? "" : String(s.student_count), "aria-label": "Students in " + s.name } });
    const row = { section: s, input };
    sectionRows.push(row);
    input.addEventListener("keydown", (event) => {   // Enter saves this row
      if (event.key === "Enter") { event.preventDefault(); saveSections([row]); }
    });
    return el("tr", { className: s.student_count == null ? "dp-missing" : "" }, [
      el("td", {}, [el("strong", { text: s.name })]),
      el("td", {}, [input]),
      el("td", { className: "dp-row-actions" }, [button("Save", () => saveSections([row]), true)])
    ]);
  }

  const countOf = (row) => row.input.value.trim();
  const changed = (row) => countOf(row) !== (row.section.student_count == null ? "" : String(row.section.student_count));

  /* One request per section, one after another; stops at the first refusal. */
  async function saveSections(rows) {
    const todo = rows.filter(changed);
    if (!todo.length) { msg("dpSectionsMsg", "Nothing changed."); return; }
    const bad = todo.find((r) => !/^\d+$/.test(countOf(r)) || Number(countOf(r)) < 1 || Number(countOf(r)) > MAX);
    if (bad) {
      msg("dpSectionsMsg", bad.section.name + ": the number of students is 1 to " + MAX + " (a number can't be cleared).", "error");
      bad.input.focus();
      return;
    }
    const forDept = dept;
    $("dpSectionsSaveAll").disabled = true;
    let saved = 0;
    try {
      for (const r of todo) {
        msg("dpSectionsMsg", "Saving " + r.section.name + "…");
        await api.request("PUT", "/api/sections/" + r.section.id, { body: { student_count: Number(countOf(r)) } });
        saved++;
      }
    } catch (err) {
      const left = todo.slice(saved).map((r) => r.section.name);
      fail("dpSectionsMsg", { message: (saved ? saved + " saved. " : "") + "Not saved: " + left.join(", ") + ". " + err.message });
      return;
    } finally {
      $("dpSectionsSaveAll").disabled = false;
    }
    if (forDept !== dept) return;
    await loadSections();
    msg("dpSectionsMsg", saved === 1 ? todo[0].section.name + " saved." : saved + " sections saved.", "ok");
  }

  $("dpSectionsSaveAll").addEventListener("click", () => saveSections(sectionRows));

  // Add a room: an admin's only (Wajiha's coordinator changes, point 5). A coordinator's
  // rooms come from a rooms or timetable upload; the server refuses them too (POST /api/rooms).
  $("dpRoomForm").hidden = !isAdmin;
  $("dpRoomForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const name = $("dpRoomName").value.trim();
    const seats = $("dpRoomCap").value.trim();
    if (!name) { msg("dpRoomMsg", "Enter the room's name.", "error"); $("dpRoomName").focus(); return; }
    if (!/^\d+$/.test(seats) || Number(seats) < 1 || Number(seats) > MAX) {
      msg("dpRoomMsg", "Capacity is the number of seats, 1 to " + MAX + ".", "error");
      $("dpRoomCap").focus();
      return;
    }
    const body = { name, capacity: Number(seats), room_type: $("dpRoomType").value, department_id: dept.id };
    const building = $("dpRoomBuilding").value.trim();
    if (!building) { msg("dpRoomMsg", "Enter the building.", "error"); $("dpRoomBuilding").focus(); return; }
    body.building = building;

    const btn = $("dpRoomAdd");
    btn.disabled = true;
    msg("dpRoomMsg", "Adding…");
    try {
      await api.request("POST", "/api/rooms", { body });
      $("dpRoomForm").reset();
      msg("dpRoomMsg", name + " added to " + dept.code + ".", "ok");
      loadRooms();
    } catch (err) {
      fail("dpRoomMsg", err);   // 409: a room with this name exists
    } finally {
      btn.disabled = false;
    }
  });

  /* ---- Events ------------------------------------------------------------- */
  const dates = (ev) => (ev.end_date && ev.end_date !== ev.start_date ? ev.start_date + " to " + ev.end_date : ev.start_date);

  async function loadEvents() {
    const tableEl = $("dpEventsTable");
    const forDept = dept;
    TT.clear(tableEl);
    let events;
    try {
      events = await api.request("GET", "/api/events", { query: { department_id: forDept.id, limit: 500 } });
    } catch (err) {
      if (forDept === dept) fail("dpEventsMsg", err);
      return;
    }
    if (forDept !== dept) return;   // another department was picked meanwhile
    $("dpEventsEmpty").hidden = events.length > 0;
    if (!events.length) return;
    tableEl.appendChild(headRow(["Event", "Type", "Dates", "Where", "For", ""]));
    tableEl.appendChild(el("tbody", {}, events.map((ev) => {
      const actions = el("td", { className: "dp-row-actions" });
      if (ev.department_id === dept.id || isAdmin) {
        actions.appendChild(button("Edit", () => startEdit(ev)));
        actions.appendChild(button("Delete", () => removeEvent(ev)));
      }
      return el("tr", {}, [
        el("td", {}, [el("strong", { text: ev.title }), ev.description ? el("small", { className: "dp-desc", text: ev.description }) : null]),
        cell(TYPE_LABEL[ev.event_type] || ev.event_type), cell(dates(ev)), cell(ev.location),
        cell(ev.department_id == null ? "Whole university" : dept.code), actions
      ]);
    })));
  }

  function startEdit(ev) {
    editing = ev;
    $("dpEvTitle").value = ev.title;
    $("dpEvType").value = ev.event_type;
    $("dpEvStart").value = ev.start_date || "";
    $("dpEvEnd").value = ev.end_date || "";
    $("dpEvLocation").value = ev.location || "";
    $("dpEvDesc").value = ev.description || "";
    $("dpEvWide").checked = ev.department_id == null;
    $("dpEventFormTitle").textContent = "Edit: " + ev.title;
    $("dpEvSave").textContent = "Save changes";
    $("dpEvCancel").hidden = false;
    msg("dpEvMsg", "");
    $("dpEvTitle").focus();
  }

  function cancelEdit() {
    editing = null;
    $("dpEventForm").reset();
    $("dpEventFormTitle").textContent = "Add an event";
    $("dpEvSave").textContent = "Add event";
    $("dpEvCancel").hidden = true;
  }
  $("dpEvCancel").addEventListener("click", () => { cancelEdit(); msg("dpEvMsg", ""); });

  $("dpEventForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const title = $("dpEvTitle").value.trim();
    const start = $("dpEvStart").value;
    const end = $("dpEvEnd").value;
    if (!title) { msg("dpEvMsg", "Enter a title.", "error"); $("dpEvTitle").focus(); return; }
    if (!start) { msg("dpEvMsg", "Choose the start date.", "error"); $("dpEvStart").focus(); return; }
    if (end && end < start) { msg("dpEvMsg", "The end date can't be before the start date.", "error"); $("dpEvEnd").focus(); return; }
    const body = {
      title, event_type: $("dpEvType").value, start_date: start, end_date: end || null,
      location: $("dpEvLocation").value.trim() || null, description: $("dpEvDesc").value.trim() || null,
      department_id: isAdmin && $("dpEvWide").checked ? null : dept.id
    };

    const btn = $("dpEvSave");
    btn.disabled = true;
    msg("dpEvMsg", "Saving…");
    try {
      if (editing) await api.request("PUT", "/api/events/" + editing.id, { body });
      else await api.request("POST", "/api/events", { body });
      const done = editing ? "Event saved." : title + " added.";
      cancelEdit();
      msg("dpEvMsg", done, "ok");
      loadEvents();
    } catch (err) {
      fail("dpEvMsg", err);
    } finally {
      btn.disabled = false;
    }
  });

  async function removeEvent(ev) {
    if (!window.confirm("Delete the event \"" + ev.title + "\"?")) return;
    msg("dpEventsMsg", "Deleting…");
    try {
      await api.request("DELETE", "/api/events/" + ev.id);
    } catch (err) {
      fail("dpEventsMsg", err);
      return;
    }
    if (editing && editing.id === ev.id) cancelEdit();
    await loadEvents();
    msg("dpEventsMsg", "\"" + ev.title + "\" deleted.", "ok");
  }

  loadAll();
})();
