
/* ==========================================================================
   tt-dept-timetable.js - dept-timetable.html (hod, coordinator, admin).

   HOD:
     - View own department timetable.
     - Use filters.
     - Cannot add, change or remove classes.

   Coordinator:
     - View and manage own department timetable.

   Admin:
     - Select any department.
     - View and manage its timetable.

   API:
     GET    /api/timetable?department_id=
     GET    /api/sections?department_id=
     GET    /api/courses?department_id=
     GET    /api/teachers
     GET    /api/rooms?department_id=
     POST   /api/timetable
     PUT    /api/timetable/{id}
     DELETE /api/timetable/{id}

   Backend must enforce department-level permissions and reject
   unauthorized write requests.
   ========================================================================== */

(async function () {
  "use strict";

  const api = window.TTApi;
  const el = TT.el;
  const $ = (id) => document.getElementById(id);

  const me = await TT.init({
    allowed: ["hod", "coordinator", "admin"]
  });

  if (!me) return;

  const isAdmin = me.role === "admin";
  const canEdit = me.role === "coordinator" || isAdmin;

  const NONE = "";
  const NOT_STATED = "none";

  let depts = [];
  let dept = null;
  let sections = [];
  let sectionById = new Map();
  let courses = [];
  let teachers = [];
  let rooms = [];
  let entries = [];
  let names = null;
  let editing = null;
  let loadRun = 0;

  /* ---- Page access and visibility --------------------------------------- */

  function stop(text) {
    $("dtNotice").hidden = false;
    $("dtNotice").textContent = text;

    $("dtFilters").hidden = true;
    $("dtForm").hidden = true;

    $("dtSummary").textContent = "";
  }

  function applyRoleUI() {
    // HOD can view but cannot make timetable changes.
    $("dtAdd").hidden = !canEdit;
    $("dtForm").hidden = true;
  }

  applyRoleUI();

  if (api.isMock) {
    stop(
      "Demo mode: this page needs the real backend. " +
      "Set API_BASE in js/timetable/tt-config.js."
    );
    return;
  }

  if (!isAdmin && me.department_id == null) {
    stop(
      "Your account has no department yet. " +
      "An admin sets it on the users screen."
    );
    return;
  }

  /* ---- Section names -> program, semester, shift ------------------------- */

  const ROMAN = {
    I: 1,
    II: 2,
    III: 3,
    IV: 4,
    V: 5,
    VI: 6,
    VII: 7,
    VIII: 8,
    IX: 9,
    X: 10,
    XI: 11,
    XII: 12
  };

  function parseSection(name) {
    const text = String(name || "");

    const program =
      (text.match(/^\s*([A-Za-z]+)/) || [])[1];

    const roman = text.match(
      /(?:^|[^A-Za-z])(XII|XI|IX|X|VIII|VII|VI|IV|V|III|II|I)(?=[^A-Za-z]|$)/
    );

    const compact = text.match(
      /^\s*[A-Za-z]+\s*-?\s*(\d{1,2})\s*[A-Za-z]?\s*$/
    );

    const trailing = text.match(/-\s*(\d{1,2})\s*$/);

    const number = compact || trailing;

    let semester = roman
      ? ROMAN[roman[1]]
      : (number ? Number(number[1]) : null);

    if (semester != null && (semester < 1 || semester > 12)) {
      semester = null;
    }

    const shift =
      /(?:^|[^A-Za-z])mor/i.test(text)
        ? "Morning"
        : /(?:^|[^A-Za-z])eve/i.test(text)
          ? "Evening"
          : null;

    return {
      program: program ? program.toUpperCase() : "Other",
      semester,
      shift
    };
  }

  /* ---- Small helpers ----------------------------------------------------- */

  const msg = (text, kind) =>
    TT.showMsg($("dtMsg"), text, kind);

  const formMsg = (text, kind) =>
    TT.showMsg($("dtFormMsg"), text, kind);

  function option(value, text, selected) {
    const o = el("option", {
      text,
      attrs: {
        value: String(value)
      }
    });

    if (selected) o.selected = true;

    return o;
  }

  function fill(select, options, keep) {
    const before = keep ? select.value : null;

    TT.clear(select);

    options.forEach((o) => {
      select.appendChild(o);
    });

    if (
      before !== null &&
      Array.from(select.options).some((o) => o.value === before)
    ) {
      select.value = before;
    }
  }

  function button(text, onClick, solid) {
    const b = el("button", {
      className: "btn small " + (solid ? "solid" : "dark"),
      text,
      attrs: {
        type: "button"
      }
    });

    b.addEventListener("click", onClick);

    return b;
  }

  const sectionName = (id) => {
    return (
      sectionById.get(id) ||
      {
        name: names
          ? names.sectionLabel(id)
          : "Section #" + id
      }
    ).name;
  };

  const teacherName = (id) => {
    if (id == null) return "No teacher";

    const teacher = teachers.find((x) => x.id === id);

    return teacher
      ? teacher.name
      : names.teacherLabel(id);
  };

  const plural = (n, one, many) =>
    n + " " + (n === 1 ? one : (many || one + "s"));

  const describe = (e) =>
    names.courseCode(e.course_id) +
    " for " + sectionName(e.section_id) +
    " on " + e.day_of_week +
    " " + TT.hhmm(e.start_time) +
    "–" + TT.hhmm(e.end_time);

  /* ---- Loading ----------------------------------------------------------- */

  async function allEntries(departmentId) {
    const out = [];

    for (let skip = 0; ; skip += 2000) {
      const page = await api.request(
        "GET",
        "/api/timetable",
        {
          query: {
            department_id: departmentId,
            skip,
            limit: 2000
          }
        }
      );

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
        api.request(
          "GET",
          "/api/sections",
          {
            query: {
              department_id: dept.id
            }
          }
        ),

        api.request(
          "GET",
          "/api/courses",
          {
            query: {
              department_id: dept.id,
              limit: 500
            }
          }
        ),

        api.request(
          "GET",
          "/api/teachers"
        ),

        api.request(
          "GET",
          "/api/rooms",
          {
            query: {
              department_id: dept.id,
              limit: 500
            }
          }
        ),

        allEntries(dept.id),

        names || TT.loadNames()
      ]);
    } catch (err) {
      if (run !== loadRun) return;

      $("dtSummary").textContent =
        "The timetable could not be loaded.";

      TT.showError($("dtMsg"), err);

      return;
    }

    if (run !== loadRun) return;

    let rawSections;

    [
      rawSections,
      courses,
      teachers,
      rooms,
      entries,
      names
    ] = got;

    sections = rawSections.map((s) =>
      Object.assign({}, s, parseSection(s.name))
    );

    sectionById = new Map(
      sections.map((s) => [s.id, s])
    );

    msg("");

    buildFilters(false);
    render();
  }

  async function reloadEntries() {
    const run = loadRun;

    const fresh = await allEntries(dept.id);

    if (run !== loadRun) return;

    entries = fresh;

    render();
  }

  /* ---- Filters ----------------------------------------------------------- */

  function taught() {
    const used = new Set(
      entries.map((e) => e.section_id)
    );

    return used.size
      ? sections.filter((s) => used.has(s.id))
      : sections;
  }

  function matching(level) {
    const program = $("dtProgram").value;
    const semester = $("dtSemester").value;
    const shift = $("dtShift").value;

    return taught().filter((s) =>
      (program === NONE || s.program === program) &&
      (
        level < 2 ||
        semester === NONE ||
        String(
          s.semester == null
            ? NOT_STATED
            : s.semester
        ) === semester
      ) &&
      (
        level < 3 ||
        shift === NONE ||
        (s.shift || NOT_STATED) === shift
      )
    );
  }

  function buildFilters(keep) {
    const programs = Array.from(
      new Set(taught().map((s) => s.program))
    ).sort();

    fill(
      $("dtProgram"),
      [
        option(NONE, "All programs")
      ].concat(
        programs.map((p) => option(p, p))
      ),
      keep
    );

    buildSemesters(keep);
  }

  function buildSemesters(keep) {
    const list = matching(1);

    const sems = Array.from(
      new Set(list.map((s) => s.semester))
    ).sort(
      (a, b) =>
        (a == null) - (b == null) || a - b
    );

    fill(
      $("dtSemester"),
      [
        option(NONE, "All semesters")
      ].concat(
        sems.map((n) =>
          n == null
            ? option(NOT_STATED, "Not stated")
            : option(n, "Semester " + n)
        )
      ),
      keep
    );

    buildShifts(keep);
  }

  function buildShifts(keep) {
    const list = matching(2);

    const shifts = ["Morning", "Evening"].filter(
      (s) => list.some((x) => x.shift === s)
    );

    if (
      list.some((x) => !x.shift) &&
      shifts.length
    ) {
      shifts.push(NOT_STATED);
    }

    $("dtShiftLabel").hidden =
      !sections.some((s) => s.shift);

    fill(
      $("dtShift"),
      [
        option(NONE, "Both shifts")
      ].concat(
        shifts.map((s) =>
          option(
            s,
            s === NOT_STATED ? "Not stated" : s
          )
        )
      ),
      keep
    );

    buildSectionList(keep);
  }

  function buildSectionList(keep) {
    const list = matching(3);

    fill(
      $("dtSection"),
      [
        option(
          NONE,
          "All " + plural(list.length, "section") + " above"
        )
      ].concat(
        list.map((s) => option(s.id, s.name))
      ),
      keep
    );
  }

  $("dtProgram").addEventListener("change", () => {
    buildSemesters(false);
    render();
  });

  $("dtSemester").addEventListener("change", () => {
    buildShifts(false);
    render();
  });

  $("dtShift").addEventListener("change", () => {
    buildSectionList(false);
    render();
  });

  $("dtSection").addEventListener("change", render);

  function shownSections() {
    const one = $("dtSection").value;

    return one === NONE
      ? matching(3)
      : sections.filter(
          (s) => String(s.id) === one
        );
  }

  /* ---- Weekly timetable -------------------------------------------------- */

  function render() {
    const shown = shownSections();

    const ids = new Set(
      shown.map((s) => s.id)
    );

    const visible = entries
      .filter((e) => ids.has(e.section_id))
      .sort(TT.byDayTime);

    const many = shown.length > 1;

    const week = $("dtWeek");

    TT.clear(week);

    TT.DAYS.forEach((day) => {
      const today = visible.filter(
        (e) => e.day_of_week === day
      );

      const col = el(
        "section",
        {
          className: "tt-day",
          attrs: {
            "aria-label": day
          }
        },
        [
          el("h2", {
            text: day
          })
        ]
      );

      if (!today.length) {
        col.appendChild(
          el("p", {
            className: "tt-free",
            text: "No classes"
          })
        );
      }

      today.forEach((e) => {
        col.appendChild(card(e, many));
      });

      week.appendChild(col);
    });

    const what = shown.length === 1
      ? shown[0].name
      : plural(shown.length, "section");

    $("dtSummary").textContent = !sections.length
      ? dept.name +
        " has no sections yet. Upload its timetable on the Department page."
      : what + ": " +
        plural(visible.length, "class", "classes") +
        " a week.";
  }

  function card(e, showSection) {
    const lines = [
      el("span", {
        className: "tt-time",
        text:
          TT.hhmm(e.start_time) +
          " – " +
          TT.hhmm(e.end_time)
      }),

      el("strong", {
        text: names.courseLabel(e.course_id)
      }),

      showSection
        ? el("span", {
            text: sectionName(e.section_id)
          })
        : null,

      e.group_label
        ? el("span", {
            className: "tt-tag dt-group",
            text: e.group_label
          })
        : null,

      el("span", {
        text: teacherName(e.teacher_id)
      }),

      el("span", {
        text: "Room: " + names.roomLabel(e.room_id)
      })
    ];

    // Only Coordinator and Admin can see editing actions.
    if (canEdit) {
      lines.push(
        el("div", {
          className: "dt-actions"
        }, [
          button("Change", () => openForm(e)),
          button("Remove", () => remove(e))
        ])
      );
    }

    const node = el(
      "article",
      {
        className:
          "tt-class" +
          (
            editing && editing.id === e.id
              ? " editing"
              : ""
          ),
        attrs: {
          "data-entry": String(e.id)
        }
      },
      lines
    );

    return node;
  }

  /* ---- Add or change one class ------------------------------------------- */

  function formOptions(e) {
    const sorted = sections
      .slice()
      .sort((a, b) =>
        a.name.localeCompare(b.name)
      );

    fill(
      $("dtfSection"),
      sorted.map((s) => option(s.id, s.name))
    );

    const courseOpts = courses.map((c) =>
      option(c.id, c.code + " " + c.title)
    );

    if (
      e &&
      !courses.some((c) => c.id === e.course_id)
    ) {
      courseOpts.unshift(
        option(
          e.course_id,
          names.courseLabel(e.course_id)
        )
      );
    }

    fill($("dtfCourse"), courseOpts);

    const own = teachers.filter(
      (t) => t.department_id === dept.id
    );

    const others = teachers.filter(
      (t) => t.department_id !== dept.id
    );

    const teacherOpts = [
      option(NONE, "No teacher")
    ].concat(
      own.map((t) => option(t.id, t.name))
    );

    if (others.length) {
      teacherOpts.push(
        el(
          "optgroup",
          {
            attrs: {
              label: "Other departments"
            }
          },
          others.map((t) => option(t.id, t.name))
        )
      );
    }

    fill($("dtfTeacher"), teacherOpts);

    const roomOpts = [
      option(NONE, "No room")
    ].concat(
      rooms.map((r) =>
        option(
          r.id,
          r.name +
            (
              r.capacity == null
                ? ""
                : " (" + r.capacity + " seats)"
            )
        )
      )
    );

    if (
      e &&
      e.room_id != null &&
      !rooms.some((r) => r.id === e.room_id)
    ) {
      roomOpts.push(
        option(
          e.room_id,
          names.roomLabel(e.room_id)
        )
      );
    }

    fill($("dtfRoom"), roomOpts);
  }

  function openForm(e) {
    if (!canEdit) return;

    if (!sections.length) {
      msg(
        "Add the department's sections first (upload its timetable or sections list).",
        "error"
      );
      return;
    }

    editing = e || null;

    formOptions(e);

    $("dtFormTitle").textContent = e
      ? "Change " + describe(e)
      : "Add a class";

    $("dtSave").textContent = e
      ? "Save changes"
      : "Add class";

    if (e) {
      $("dtfSection").value = String(e.section_id);
      $("dtfCourse").value = String(e.course_id);

      $("dtfTeacher").value =
        e.teacher_id == null
          ? NONE
          : String(e.teacher_id);

      $("dtfRoom").value =
        e.room_id == null
          ? NONE
          : String(e.room_id);

      $("dtfDay").value = e.day_of_week;
      $("dtfStart").value = TT.hhmm(e.start_time);
      $("dtfEnd").value = TT.hhmm(e.end_time);
      $("dtfGroup").value = e.group_label || "";
    } else {
      const one = $("dtSection").value;
      const first = shownSections()[0];

      $("dtfSection").value =
        one !== NONE
          ? one
          : (
              first
                ? String(first.id)
                : $("dtfSection").value
            );

      $("dtfTeacher").value = NONE;
      $("dtfRoom").value = NONE;
      $("dtfDay").value = "Monday";
      $("dtfStart").value = "";
      $("dtfEnd").value = "";
      $("dtfGroup").value = "";
    }

    formMsg("");

    $("dtForm").hidden = false;

    render();

    $("dtForm").scrollIntoView({
      block: "nearest"
    });

    $("dtfSection").focus();
  }

  function closeForm() {
    editing = null;

    $("dtForm").hidden = true;

    formMsg("");
  }

  $("dtAdd").addEventListener("click", () => {
    if (canEdit) openForm(null);
  });

  $("dtCancel").addEventListener("click", () => {
    closeForm();
    render();
  });

  /* ---- Save class -------------------------------------------------------- */

  $("dtForm").addEventListener("submit", async (event) => {
    event.preventDefault();

    // Extra frontend protection for HOD.
    if (!canEdit) {
      closeForm();
      return;
    }

    const start = $("dtfStart").value;
    const end = $("dtfEnd").value;

    if (!$("dtfCourse").value) {
      formMsg("Choose the course.", "error");
      return;
    }

    if (!start || !end) {
      formMsg("Choose the start and end time.", "error");
      return;
    }

    if (end <= start) {
      formMsg(
        "The end time must be after the start time.",
        "error"
      );
      return;
    }

    const idOrNull = (v) =>
      v === NONE ? null : Number(v);

    const body = {
      section_id: Number($("dtfSection").value),
      course_id: Number($("dtfCourse").value),
      teacher_id: idOrNull($("dtfTeacher").value),
      room_id: idOrNull($("dtfRoom").value),
      day_of_week: $("dtfDay").value,
      start_time: start,
      end_time: end,
      group_label:
        $("dtfGroup").value.trim() || null
    };

    const was = editing;
    const run = loadRun;

    $("dtSave").disabled = true;

    formMsg("Saving…");

    let saved;

    try {
      saved = was
        ? await api.request(
            "PUT",
            "/api/timetable/" + was.id,
            { body }
          )
        : await api.request(
            "POST",
            "/api/timetable",
            { body }
          );
    } catch (err) {
      TT.showError($("dtFormMsg"), err);
      return;
    } finally {
      $("dtSave").disabled = false;
    }

    if (run !== loadRun) return;

    closeForm();

    try {
      await reloadEntries();
    } catch (err) {
      entries = entries
        .filter((e) => !was || e.id !== was.id)
        .concat([saved]);

      render();
    }

    msg(
      (was ? "Changed: " : "Added: ") +
      describe(saved) +
      (
        saved.teacher_id == null
          ? ". Its students are told."
          : ". Its teacher and students are told."
      ),
      "ok"
    );
  });

  /* ---- Remove class ------------------------------------------------------ */

  async function remove(e) {
    if (!canEdit) return;

    if (
      !window.confirm(
        "Remove " + describe(e) +
        "? Its teacher and students are told, and swap requests " +
        "about this class are deleted."
      )
    ) {
      return;
    }

    const run = loadRun;

    msg("Removing…");

    try {
      await api.request(
        "DELETE",
        "/api/timetable/" + e.id
      );
    } catch (err) {
      TT.showError($("dtMsg"), err);
      return;
    }

    if (run !== loadRun) return;

    if (editing && editing.id === e.id) {
      closeForm();
    }

    entries = entries.filter(
      (x) => x.id !== e.id
    );

    render();

    msg(
      "Removed: " + describe(e) + ".",
      "ok"
    );
  }

  /* ---- Department selection --------------------------------------------- */

  try {
    depts = await api.request(
      "GET",
      "/api/departments"
    );
  } catch (err) {
    stop(
      "The departments could not be loaded: " +
      err.message
    );
    return;
  }

  if (isAdmin) {
    if (!depts.length) {
      stop("There are no departments yet.");
      return;
    }

    $("dtDeptLabel").hidden = false;

    fill(
      $("dtDept"),
      depts.map((d) =>
        option(d.id, d.code + " · " + d.name)
      )
    );

    $("dtDept").addEventListener("change", () => {
      dept = depts.find(
        (d) => String(d.id) === $("dtDept").value
      );

      if (dept) loadDepartment();
    });

    const asked = new URLSearchParams(
      window.location.search
    ).get("department");

    dept =
      depts.find((d) => String(d.id) === asked) ||
      depts[0];

    $("dtDept").value = String(dept.id);
  } else {
    dept = depts.find(
      (d) => d.id === me.department_id
    );

    if (!dept) {
      stop(
        "Your department could not be found. " +
        "Ask an admin to check your account."
      );
      return;
    }
  }

  $("dtTitle").textContent = isAdmin
    ? "Department Timetable"
    : dept.name + " Timetable";

  loadDepartment();

})();
