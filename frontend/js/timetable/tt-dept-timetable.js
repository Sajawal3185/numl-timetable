/* ==========================================================================
   tt-dept-timetable.js  -  dept-timetable.html (hod, coordinator, admin).

   The department's whole week in one place, and one class changed by hand
   without uploading the file again:
     GET    /api/timetable?department_id=     every class of its sections
     GET    /api/sections?department_id=      the filters and the form
     GET    /api/courses?department_id=, /api/teachers, /api/rooms?department_id=
     POST   /api/timetable                    add a class
     PUT    /api/timetable/{id}               change it
     DELETE /api/timetable/{id}               remove it (and swap requests about it)
   The last three are the PHP backend's (TimetableEntryController). The server
   checks every save against every class and makeup: a teacher, room or section
   in two places at once is 409, and its message names the class in the way. It
   tells the class's teacher and students (schedule_changed). There is one
   database, so the Archive's My Timetable shows the change straight away.

   Filters come from the section names, as the department writes them:
     "BSSE - B35 V-A-Mor"  program BSSE, semester 5 (V), morning
     "BSCS 45 - V -A"      program BSCS, semester 5
     "BSIT - B9 - 3"       program BSIT, semester 3 (the number at the end)
     "BSSE-5A"             program BSSE, semester 5
   A name that says no semester or shift is under "Not stated".

   Coordinators see their own department; admins pick one, and so does the
   HOD, read-only (R7, Q10). The backend checks the department on every change (403).

   Drafts (web_hod.docx R8-R17, R50; answers of 18 Dec Q2, Q3): a coordinator
   never changes live. They start a draft (a copy of live), change it here
   (or upload into it on the Department page), and send it to the HOD:
     GET  /api/timetable-drafts?status=open   their department's open draft
     GET  /api/timetable-drafts/{id}          its classes, and added/changed/removed
     POST /api/timetable-drafts               start one
     POST/PUT/DELETE /api/timetable-drafts/{id}/entries[/{entryId}]
     POST /api/timetable-drafts/{id}/submit | /discard
   While it waits for the HOD it can't be changed; rejected, it shows the HOD's
   note and can be changed and sent again. An admin still changes live here (Q5).
   ========================================================================== */
(async function () {
  "use strict";

  const api = window.TTApi;
  const el = TT.el;
  const $ = (id) => document.getElementById(id);

  const me = await TT.init({ allowed: ["hod", "coordinator", "admin"] });
  if (!me) return;

  const isAdmin = me.role === "admin";
  // The HOD views the department's week but never changes it (R2-R4, web_hod.docx):
  // no Add, no Change or Remove on a class. Hiding them is only what is SHOWN; the
  // backend refuses a HOD's POST/PUT/DELETE with 403 whatever the page does.
  const canEdit = me.role !== "hod";
  const usesDrafts = me.role === "coordinator";   // R8, Q2: a coordinator's changes go to a draft
  let draft = null;                               // the open draft, with its classes; null: live is shown
  const NONE = "";            // "All …" in a filter, "No teacher" / "No room" in the form
  const NOT_STATED = "none";  // a section whose name says no semester or shift

  let depts = [];
  let dept = null;
  let sections = [];          // the department's, each with .program, .semester, .shift
  let sectionById = new Map();
  let courses = [];
  let teachers = [];
  let rooms = [];
  let entries = [];
  let names = null;           // TT.loadNames(): labels for anything outside the department
  let editing = null;         // the class in the form, or null when adding
  let loadRun = 0;            // a late answer for another department is dropped

  function stop(text) {
    $("dtNotice").hidden = false;
    $("dtNotice").textContent = text;
    $("dtFilters").hidden = true;
    $("dtForm").hidden = true;
    $("dtSummary").textContent = "";
  }

  if (api.isMock) {
    stop("Demo mode: this page needs the real backend. Set API_BASE in js/timetable/tt-config.js.");
    return;
  }
  if (!isAdmin && me.department_id == null) {
    stop("Your account has no department yet. An admin sets it on the users screen.");
    return;
  }

  /* ---- Section names -> program, semester, shift ------------------------- */
  const ROMAN = { I: 1, II: 2, III: 3, IV: 4, V: 5, VI: 6, VII: 7, VIII: 8, IX: 9, X: 10, XI: 11, XII: 12 };

  function parseSection(name) {
    const text = String(name || "");
    const program = (text.match(/^\s*([A-Za-z]+)/) || [])[1];
    const roman = text.match(/(?:^|[^A-Za-z])(XII|XI|IX|X|VIII|VII|VI|IV|V|III|II|I)(?=[^A-Za-z]|$)/);
    const compact = text.match(/^\s*[A-Za-z]+\s*-?\s*(\d{1,2})\s*[A-Za-z]?\s*$/);   // "BSSE-5A"
    const trailing = text.match(/-\s*(\d{1,2})\s*$/);
    const number = compact || trailing;
    let semester = roman ? ROMAN[roman[1]] : (number ? Number(number[1]) : null);
    if (semester != null && (semester < 1 || semester > 12)) semester = null;
    const shift = /(?:^|[^A-Za-z])mor/i.test(text) ? "Morning" : /(?:^|[^A-Za-z])eve/i.test(text) ? "Evening" : null;
    return { program: program ? program.toUpperCase() : "Other", semester, shift };
  }

  /* ---- Small helpers ------------------------------------------------------ */
  const msg = (text, kind) => TT.showMsg($("dtMsg"), text, kind);
  const formMsg = (text, kind) => TT.showMsg($("dtFormMsg"), text, kind);

  function option(value, text, selected) {
    const o = el("option", { text, attrs: { value: String(value) } });
    if (selected) o.selected = true;
    return o;
  }

  function fill(select, options, keep) {
    const before = keep ? select.value : null;
    TT.clear(select);
    options.forEach((o) => select.appendChild(o));
    if (before !== null && Array.from(select.options).some((o) => o.value === before)) select.value = before;
  }

  function button(text, onClick, solid) {
    const b = el("button", { className: "btn small " + (solid ? "solid" : "dark"), text, attrs: { type: "button" } });
    b.addEventListener("click", onClick);
    return b;
  }

  const sectionName = (id) => (sectionById.get(id) || { name: names ? names.sectionLabel(id) : "Section #" + id }).name;
  const teacherName = (id) => {
    if (id == null) return "No teacher";
    const t = teachers.find((x) => x.id === id);
    return t ? t.name : names.teacherLabel(id);
  };
  const plural = (n, one, many) => n + " " + (n === 1 ? one : (many || one + "s"));

  /* "WEBENG for BSSE - B35 V-A-Mor on Monday 08:00–08:50" */
  const describe = (e) => names.courseCode(e.course_id) + " for " + sectionName(e.section_id) + " on " +
    e.day_of_week + " " + TT.hhmm(e.start_time) + "–" + TT.hhmm(e.end_time);

  /* Add/Change/Remove: an admin always (live); a coordinator in a draft that may change. */
  const editable = () => canEdit && (!usesDrafts || (!!draft && (draft.status === "draft" || draft.status === "rejected")));
  const inDraft = () => usesDrafts && !!draft;
  const entryPath = (id) => (inDraft() ? "/api/timetable-drafts/" + draft.id + "/entries" : "/api/timetable") + (id == null ? "" : "/" + id);

  /* ---- Loading ------------------------------------------------------------- */
  /* The classes shown: the coordinator's open draft when there is one, else live. */
  async function classes(departmentId) {
    if (usesDrafts) {
      const open = await api.request("GET", "/api/timetable-drafts", { query: { status: "open" } });
      const mine = open.find((d) => d.department_id === departmentId);
      draft = mine ? await api.request("GET", "/api/timetable-drafts/" + mine.id) : null;
      if (draft) return draft.entries;
    }
    return allEntries(departmentId);
  }

  async function allEntries(departmentId) {
    const out = [];
    for (let skip = 0; ; skip += 2000) {   // the API's largest page
      const page = await api.request("GET", "/api/timetable", { query: { department_id: departmentId, skip, limit: 2000 } });
      out.push(...page);
      if (page.length < 2000) return out;
    }
  }

  async function loadDepartment() {
    const run = ++loadRun;
    closeForm();
    msg("Loading " + dept.name + "…");
    $("dtSummary").textContent = "Loading the timetable…";
    TT.clear($("dtWeek"));
    let got;
    try {
      got = await Promise.all([
        api.request("GET", "/api/sections", { query: { department_id: dept.id } }),
        api.request("GET", "/api/courses", { query: { department_id: dept.id, limit: 500 } }),
        api.request("GET", "/api/teachers"),
        api.request("GET", "/api/rooms", { query: { department_id: dept.id, limit: 500 } }),
        classes(dept.id),
        names || TT.loadNames()
      ]);
    } catch (err) {
      if (run !== loadRun) return;
      $("dtSummary").textContent = "The timetable could not be loaded.";
      TT.showError($("dtMsg"), err);
      return;
    }
    if (run !== loadRun) return;
    let rawSections;
    [rawSections, courses, teachers, rooms, entries, names] = got;
    sections = rawSections.map((s) => Object.assign({}, s, parseSection(s.name)));
    // A coordinator runs their own program only (Wajiha's point 12): SE's coordinator
    // BSSE, CS's BSCS. The server sends only those classes and refuses adding to others.
    const ownProgram = me.role === "coordinator" && dept.code ? "BS" + String(dept.code).toUpperCase() : null;
    if (ownProgram && sections.some((s) => s.program === ownProgram)) sections = sections.filter((s) => s.program === ownProgram);
    sectionById = new Map(sections.map((s) => [s.id, s]));
    msg("");
    buildFilters(false);
    render();
  }

  async function reloadEntries() {
    const run = loadRun;
    const fresh = await classes(dept.id);
    if (run !== loadRun) return;
    entries = fresh;
    render();
  }

  /* ---- Filters ------------------------------------------------------------- */
  /* The sections the current timetable has classes for: an older upload's
     sections (BSCS after an SE-only file) are not offered. A department with
     no classes yet lists them all. The Add form still offers every section. */
  function taught() {
    const used = new Set(entries.map((e) => e.section_id));
    return used.size ? sections.filter((s) => used.has(s.id)) : sections;
  }

  function matching(level) {
    const program = $("dtProgram").value;
    const semester = $("dtSemester").value;
    const shift = $("dtShift").value;
    return taught().filter((s) =>
      (program === NONE || s.program === program) &&
      (level < 2 || semester === NONE || String(s.semester == null ? NOT_STATED : s.semester) === semester) &&
      (level < 3 || shift === NONE || (s.shift || NOT_STATED) === shift));
  }

  /* Each filter lists only what the ones before it leave. keep: keep a choice
     that is still in the list (after a save); otherwise start from "All". */
  function buildFilters(keep) {
    const programs = Array.from(new Set(taught().map((s) => s.program))).sort();
    fill($("dtProgram"), [option(NONE, "All programs")].concat(programs.map((p) => option(p, p))), keep);
    buildSemesters(keep);
  }

  function buildSemesters(keep) {
    const list = matching(1);
    const sems = Array.from(new Set(list.map((s) => s.semester))).sort((a, b) => (a == null) - (b == null) || a - b);
    fill($("dtSemester"), [option(NONE, "All semesters")].concat(sems.map((n) =>
      n == null ? option(NOT_STATED, "Not stated") : option(n, "Semester " + n))), keep);
    buildShifts(keep);
  }

  function buildShifts(keep) {
    const list = matching(2);
    const shifts = ["Morning", "Evening"].filter((s) => list.some((x) => x.shift === s));
    if (list.some((x) => !x.shift) && shifts.length) shifts.push(NOT_STATED);
    // a department whose names never say a shift doesn't need the filter
    // Only worth showing when there is a choice: a department whose sections are
    // all one shift (only morning sections uploaded) would offer "Both shifts" and
    // "Morning", which show the same classes and read like a broken filter.
    $("dtShiftLabel").hidden = new Set(sections.map((s) => s.shift || "")).size < 2;
    fill($("dtShift"), [option(NONE, "Both shifts")].concat(shifts.map((s) =>
      option(s, s === NOT_STATED ? "Not stated" : s))), keep);
    buildSectionList(keep);
  }

  function buildSectionList(keep) {
    const list = matching(3);
    fill($("dtSection"), [option(NONE, "All " + plural(list.length, "section") + " above")]
      .concat(list.map((s) => option(s.id, s.name))), keep);
  }

  $("dtProgram").addEventListener("change", () => { buildSemesters(false); render(); });
  $("dtSemester").addEventListener("change", () => { buildShifts(false); render(); });
  $("dtShift").addEventListener("change", () => { buildSectionList(false); render(); });
  $("dtSection").addEventListener("change", render);

  function shownSections() {
    const one = $("dtSection").value;
    return one === NONE ? matching(3) : sections.filter((s) => String(s.id) === one);
  }

  /* ---- The draft ----------------------------------------------------------- */
  const draftMsg = (text, kind) => TT.showMsg($("dtDraftMsg"), text, kind);

  function renderDraft() {
    if (!usesDrafts) return;
    $("dtDraft").hidden = false;
    const c = draft && draft.changes;
    const changed = c ? c.added + c.changed + c.removed : 0;
    $("dtDraftStart").hidden = !!draft;
    $("dtDraftSubmit").hidden = !draft || draft.status === "pending";
    $("dtDraftSubmit").disabled = !changed;
    $("dtDraftSubmit").title = changed ? "" : "Nothing in this draft differs from live yet.";
    $("dtDraftDiscard").hidden = !draft;
    $("dtDraftDiscard").textContent = draft && draft.status === "pending" ? "Withdraw and discard" : "Discard draft";
    $("dtDraftNote").hidden = !(draft && draft.status === "rejected" && draft.decision_note);
    $("dtAdd").hidden = !editable();
    if (!draft) {
      $("dtDraftTitle").textContent = "Live timetable";
      $("dtDraftState").textContent = "This is the live timetable: teachers and students see it. To change it, start a draft, " +
        "a copy you change and send to the HOD. Live stays as it is until the HOD approves the draft.";
      return;
    }
    const diff = plural(c.added, "class", "classes") + " added, " + c.changed + " changed, " + c.removed + " removed";
    $("dtDraftTitle").textContent = "Draft #" + draft.id + (draft.status === "pending" ? ": waiting for the HOD"
      : draft.status === "rejected" ? ": rejected" : "");
    $("dtDraftState").textContent = draft.status === "pending"
      ? "Sent to the HOD" + (draft.submitted_at ? " on " + TT.when(draft.submitted_at) : "") + " (" + diff + " against live). " +
        "It can't be changed while the HOD decides."
      : "Below is your draft, not live: " + diff + " against live. Nobody sees it until the HOD approves it.";
    if (draft.status === "rejected") {
      $("dtDraftNote").textContent = "Rejected by " + (draft.decided_by_name || "the HOD") + ": " + draft.decision_note +
        " Change the draft and send it again.";
    }
  }

  $("dtDraftStart").addEventListener("click", async () => {
    const run = loadRun;
    $("dtDraftStart").disabled = true;
    draftMsg("Starting a draft…");
    try {
      draft = await api.request("POST", "/api/timetable-drafts", { body: { department_id: dept.id } });
    } catch (err) {
      TT.showError($("dtDraftMsg"), err);
      return;
    } finally {
      $("dtDraftStart").disabled = false;
    }
    if (run !== loadRun) return;
    entries = draft.entries;
    buildFilters(true);
    render();
    draftMsg("Draft #" + draft.id + " started: a copy of live. Change it, then send it to the HOD.", "ok");
  });

  $("dtDraftSubmit").addEventListener("click", async () => {
    if (!window.confirm("Send draft #" + draft.id + " to the HOD? You can't change it while the HOD decides.")) return;
    draftMsg("Sending…");
    try {
      await api.request("POST", "/api/timetable-drafts/" + draft.id + "/submit");
      closeForm();
      await reloadEntries();
    } catch (err) {
      TT.showError($("dtDraftMsg"), err);
      return;
    }
    draftMsg("Sent to the HOD. You are told when it is approved or rejected.", "ok");
  });

  $("dtDraftDiscard").addEventListener("click", async () => {
    if (!window.confirm("Discard draft #" + draft.id + "? Its changes are lost; the live timetable stays as it is.")) return;
    const id = draft.id;
    draftMsg("Discarding…");
    try {
      await api.request("POST", "/api/timetable-drafts/" + id + "/discard");
      closeForm();
      await reloadEntries();
    } catch (err) {
      TT.showError($("dtDraftMsg"), err);
      return;
    }
    buildFilters(true);
    render();
    draftMsg("Draft #" + id + " discarded. This is the live timetable again.", "ok");
  });

  /* ---- The week ------------------------------------------------------------ */
  function render() {
    renderDraft();
    const shown = shownSections();
    const ids = new Set(shown.map((s) => s.id));
    const visible = entries.filter((e) => ids.has(e.section_id)).sort(TT.byDayTime);
    const many = shown.length > 1;

    const week = $("dtWeek");
    TT.clear(week);
    TT.DAYS.slice(0, 5).forEach((day) => {   // classes are Monday to Friday only
      const today = visible.filter((e) => e.day_of_week === day);
      const col = el("section", { className: "tt-day", attrs: { "aria-label": day } }, [el("h2", { text: day })]);
      if (!today.length) col.appendChild(el("p", { className: "tt-free", text: "No classes" }));
      today.forEach((e) => col.appendChild(card(e, many)));
      week.appendChild(col);
    });

    const what = (inDraft() ? "Draft #" + draft.id + " · " : "") + (shown.length === 1 ? shown[0].name : plural(shown.length, "section"));
    $("dtSummary").textContent = !sections.length
      ? dept.name + " has no sections yet. Upload its timetable on the Department page."
      : what + ": " + plural(visible.length, "class", "classes") + " a week.";
  }

  function card(e, showSection) {
    const lines = [
      el("span", { className: "tt-time", text: TT.hhmm(e.start_time) + " – " + TT.hhmm(e.end_time) }),
      el("strong", { text: names.courseLabel(e.course_id) }),
      showSection ? el("span", { text: sectionName(e.section_id) }) : null,
      e.group_label ? el("span", { className: "tt-tag dt-group", text: e.group_label }) : null,
      el("span", { text: teacherName(e.teacher_id) }),
      el("span", { text: "Room: " + names.roomLabel(e.room_id) }),
      // Change and Remove: an admin on live; a coordinator only in the department's
      // draft, which the HOD reviews (web_hod.docx; Wajiha's point 10 kept for live).
      editable() ? el("div", { className: "dt-actions" }, [
        button("Change", () => openForm(e)),
        button("Remove", () => remove(e))
      ]) : null
    ];
    const node = el("article", { className: "tt-class" + (editing && editing.id === e.id ? " editing" : ""),
      attrs: { "data-entry": String(e.id) } }, lines);
    return node;
  }

  /* ---- Add or change one class -------------------------------------------- */
  function formOptions(e) {
    const sorted = sections.slice().sort((a, b) => a.name.localeCompare(b.name));
    fill($("dtfSection"), sorted.map((s) => option(s.id, s.name)));

    const courseOpts = courses.map((c) => option(c.id, c.code + " " + c.title));
    if (e && !courses.some((c) => c.id === e.course_id)) courseOpts.unshift(option(e.course_id, names.courseLabel(e.course_id)));
    fill($("dtfCourse"), courseOpts);

    // the department's teachers first, then the others (a visiting teacher)
    const own = teachers.filter((t) => t.department_id === dept.id);
    const others = teachers.filter((t) => t.department_id !== dept.id);
    const teacherOpts = [option(NONE, "No teacher")].concat(own.map((t) => option(t.id, t.name)));
    if (others.length) teacherOpts.push(el("optgroup", { attrs: { label: "Other departments" } }, others.map((t) => option(t.id, t.name))));
    fill($("dtfTeacher"), teacherOpts);

    const roomOpts = [option(NONE, "No room")].concat(rooms.map((r) =>
      option(r.id, r.name + (r.capacity == null ? "" : " (" + r.capacity + " seats)"))));
    if (e && e.room_id != null && !rooms.some((r) => r.id === e.room_id)) roomOpts.push(option(e.room_id, names.roomLabel(e.room_id)));
    fill($("dtfRoom"), roomOpts);
  }

  function openForm(e) {
    if (!sections.length) { msg("Add the department's sections first (upload its timetable or sections list).", "error"); return; }
    editing = e || null;
    formOptions(e);
    $("dtFormTitle").textContent = e ? "Change " + describe(e) : "Add a class";
    $("dtSave").textContent = e ? "Save changes" : "Add class";
    if (e) {
      $("dtfSection").value = String(e.section_id);
      $("dtfCourse").value = String(e.course_id);
      $("dtfTeacher").value = e.teacher_id == null ? NONE : String(e.teacher_id);
      $("dtfRoom").value = e.room_id == null ? NONE : String(e.room_id);
      $("dtfDay").value = e.day_of_week;
      $("dtfStart").value = TT.hhmm(e.start_time);
      $("dtfEnd").value = TT.hhmm(e.end_time);
      $("dtfGroup").value = e.group_label || "";
    } else {
      const one = $("dtSection").value;
      const first = shownSections()[0];
      $("dtfSection").value = one !== NONE ? one : (first ? String(first.id) : $("dtfSection").value);
      $("dtfTeacher").value = NONE;
      $("dtfRoom").value = NONE;
      $("dtfDay").value = "Monday";
      $("dtfStart").value = "";
      $("dtfEnd").value = "";
      $("dtfGroup").value = "";
    }
    formMsg("");
    $("dtForm").hidden = false;
    render();   // marks the class being changed
    $("dtForm").scrollIntoView({ block: "nearest" });
    $("dtfSection").focus();
  }

  function closeForm() {
    editing = null;
    $("dtForm").hidden = true;
    formMsg("");
  }

  $("dtAdd").addEventListener("click", () => openForm(null));
  if (!canEdit) $("dtAdd").hidden = true;
  /* The HOD's notice says whose week it is: theirs, or another department's (Q10). */
  function showViewNotice() {
    if (canEdit) return;
    $("dtNotice").hidden = false;
    $("dtNotice").textContent = dept.id === me.department_id
      ? "As HOD you only view this timetable (read-only). The coordinator makes changes and sends them to you for review."
      : "You are viewing " + dept.name + "'s timetable (read-only). Only its coordinator changes it.";
  }
  $("dtCancel").addEventListener("click", () => { closeForm(); render(); });

  $("dtForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const start = $("dtfStart").value;
    const end = $("dtfEnd").value;
    if (!$("dtfCourse").value) { formMsg("Choose the course.", "error"); return; }
    if (!start || !end) { formMsg("Choose the start and end time.", "error"); return; }
    if (end <= start) { formMsg("The end time must be after the start time.", "error"); return; }
    const hours = TT_CONFIG.WORKING_HOURS;
    if (start < hours.start || end > hours.end) {
      formMsg("Classes are between " + hours.start + " and " + hours.end + ", the hours the university works.", "error");
      return;
    }

    const idOrNull = (v) => (v === NONE ? null : Number(v));
    const body = {
      section_id: Number($("dtfSection").value),
      course_id: Number($("dtfCourse").value),
      teacher_id: idOrNull($("dtfTeacher").value),
      room_id: idOrNull($("dtfRoom").value),
      day_of_week: $("dtfDay").value,
      start_time: start,
      end_time: end,
      group_label: $("dtfGroup").value.trim() || null
    };
    const was = editing;
    const run = loadRun;
    $("dtSave").disabled = true;
    formMsg("Saving…");
    let saved;
    try {
      saved = was
        ? await api.request("PUT", entryPath(was.id), { body })
        : await api.request("POST", entryPath(null), { body });
    } catch (err) {
      // 409: the teacher, room or section is busy then; the message names the class in the way
      TT.showError($("dtFormMsg"), err);
      return;
    } finally {
      $("dtSave").disabled = false;
    }
    if (run !== loadRun) return;   // another department was chosen meanwhile
    closeForm();
    try {
      await reloadEntries();
    } catch (err) {
      entries = entries.filter((e) => !was || e.id !== was.id).concat([saved]);   // show it anyway
      render();
    }
    msg(inDraft()
      ? (was ? "Changed in draft #" : "Added to draft #") + draft.id + ": " + describe(saved) + ". Nobody is told until the HOD approves the draft."
      : (was ? "Changed: " : "Added: ") + describe(saved) + (saved.teacher_id == null ? ". Its students are told." : ". Its teacher and students are told."), "ok");
  });

  async function remove(e) {
    const fromDraft = inDraft();
    if (!window.confirm(fromDraft ? "Remove " + describe(e) + " from draft #" + draft.id + "? Live keeps it until the HOD approves the draft."
      : "Remove " + describe(e) + "? Its teacher and students are told, and swap requests about this class are deleted.")) return;
    const run = loadRun;
    msg("Removing…");
    try {
      await api.request("DELETE", entryPath(e.id));
      if (fromDraft) await reloadEntries();   // the draft's counts against live
    } catch (err) {
      TT.showError($("dtMsg"), err);
      return;
    }
    if (run !== loadRun) return;
    if (editing && editing.id === e.id) closeForm();
    entries = entries.filter((x) => x.id !== e.id);
    render();
    msg(fromDraft ? "Removed from draft #" + draft.id + ": " + describe(e) + "." : "Removed: " + describe(e) + ".", "ok");
  }

  /* ---- Which department ---------------------------------------------------- */
  try {
    depts = await api.request("GET", "/api/departments");
  } catch (err) {
    stop("The departments could not be loaded: " + err.message);
    return;
  }
  // An admin picks any department; so does the HOD, to read it (R7, Q10: other
  // departments read-only, like their own). A coordinator sees their own only.
  const picks = isAdmin || me.role === "hod";
  const title = () => { $("dtTitle").textContent = isAdmin ? "Department Timetable" : dept.name + " Timetable"; };
  if (picks) {
    if (!depts.length) { stop("There are no departments yet."); return; }
    $("dtDeptLabel").hidden = false;
    fill($("dtDept"), depts.map((d) => option(d.id, d.code + " · " + d.name)));
    $("dtDept").addEventListener("change", () => {
      dept = depts.find((d) => String(d.id) === $("dtDept").value);
      title();
      showViewNotice();
      loadDepartment();
    });
    const asked = new URLSearchParams(window.location.search).get("department");
    dept = depts.find((d) => String(d.id) === asked) || depts.find((d) => d.id === me.department_id) || depts[0];
    $("dtDept").value = String(dept.id);
  } else {
    dept = depts.find((d) => d.id === me.department_id);
    if (!dept) { stop("Your department could not be found. Ask an admin to check your account."); return; }
  }
  title();
  showViewNotice();
  if (usesDrafts) {
    $("dtIntro").textContent = "Your department's whole week in one place. Your changes go into a draft that the HOD " +
      "approves: teachers and students see them only then.";
  }
  loadDepartment();
})();
