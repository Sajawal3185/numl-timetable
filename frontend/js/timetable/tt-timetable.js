/* ==========================================================================
   tt-timetable.js  -  timetable.html (teacher, hod, coordinator).

   A teacher's own week: GET /api/timetable?teacher_id=<their teacher row>,
   plus GET /api/makeup with the same filter, so makeup classes appear in the
   same week. Students don't come here: their week is the Archive's My
   Timetable (TT.init hands them over).

   The HOD's page is their dashboard (web_hod.docx R29-R31, image 6): the same
   week under four counts, each read from the backend:
     My Weekly Classes    the classes below (GET /api/timetable?teacher_id=)
     Department Teachers  GET /api/teachers?department_id=<theirs>
     Pending Timetables   GET /api/timetable-drafts?status=pending (their department's)
     New Notifications    GET /api/notifications/unread-count
   A count that can't be read shows "—", never a made-up number. Demo mode has
   no drafts, so it shows no counts (Q13).

   The teacher id comes from /api/auth/me (teacher_id, the linked teacher
   record). An account an admin hasn't linked yet has none: the page says so
   and shows nothing, because a wrong week would be worse than none.
   ========================================================================== */
(async function () {
  "use strict";

  const me = await TT.init({ allowed: ["teacher", "hod", "coordinator"] });
  if (!me) return;

  const summary = document.getElementById("ttSummary");
  const msg = document.getElementById("ttMsg");
  const week = document.getElementById("ttWeek");

  const filterKey = "teacher_id";
  const filterValue = me.teacher_id;

  /* ---- The HOD's counts -------------------------------------------------- */
  const stats = {};   // label -> the element that shows its number
  if (me.role === "hod" && !window.TTApi.isMock) {
    document.getElementById("ttHeading").textContent = "HOD Dashboard";
    document.getElementById("ttIntro").textContent = "Your teaching schedule and department overview. " +
      "Makeup classes are marked in purple.";
    const box = document.getElementById("ttStats");
    [
      ["My Weekly Classes", null],
      ["Department Teachers", null],
      ["Pending Timetables", window.TT_CONFIG.PAGES.review],
      ["New Notifications", null]
    ].forEach(([label, href]) => {
      stats[label] = TT.el("span", { className: "tt-stat-value", text: "…" });
      const card = TT.el(href ? "a" : "div", { className: "tt-stat", attrs: href ? { href } : {} }, [
        TT.el("span", { className: "tt-stat-label", text: label }), stats[label]
      ]);
      box.appendChild(card);
    });
    box.hidden = false;
    const put = (label, promise) => promise.then(
      (n) => { stats[label].textContent = String(n); },
      () => { stats[label].textContent = "—"; stats[label].title = "Could not be loaded"; });
    const api = window.TTApi;
    put("Department Teachers", me.department_id == null ? Promise.reject(new Error("no department"))
      : api.request("GET", "/api/teachers", { query: { department_id: me.department_id } }).then((rows) => rows.length));
    put("Pending Timetables", api.request("GET", "/api/timetable-drafts", { query: { status: "pending" } }).then((rows) => rows.length));
    put("New Notifications", api.request("GET", "/api/notifications/unread-count").then((r) => r.count));
    if (filterValue == null) put("My Weekly Classes", Promise.reject(new Error("not linked")));
  }

  if (filterValue == null) {
    summary.textContent = "No timetable to show yet.";
    // Not red for a new teacher: nothing is wrong, the link is a step still to come.
    TT.showMsg(msg, await unlinkedText(), me.role === "teacher" ? "" : "error");
    return;
  }

  /* A teacher who has just signed up lands here before anyone has linked
     them to their classes. Say that the account is fine, which department
     it is in (only that coordinator sees it), and what happens next. */
  async function unlinkedText() {
    if (me.role !== "teacher") return "Your account is not linked to a teacher record yet. " + TT.unlinkedHelp(me);
    let deptName = null;
    if (me.department_id != null) {
      try {
        const depts = await window.TTApi.request("GET", "/api/departments");
        const d = depts.find((x) => x.id === me.department_id);
        if (d) deptName = d.name;
      } catch (err) { /* the message below still makes sense without the name */ }
    }
    if (me.department_id == null) {
      return "Your account is ready, but it has no department yet, so nobody can link it to your classes. " +
        "Ask an admin to put you in your department.";
    }
    return "Your account is ready, but it is not linked to your classes yet. You are in " +
      (deptName || "your department") + ": its coordinator links you on their Department page (Staff), " +
      "and then your week shows here. Wrong department? Ask an admin to move you.";
  }

  let entries, makeups, names;
  try {
    [entries, makeups, names] = await Promise.all([
      window.TTApi.request("GET", "/api/timetable", { query: { [filterKey]: filterValue, limit: 2000 } }),
      window.TTApi.request("GET", "/api/makeup", { query: { [filterKey]: filterValue } }),
      TT.loadNames()
    ]);
  } catch (err) {
    if (stats["My Weekly Classes"]) stats["My Weekly Classes"].textContent = "—";
    summary.textContent = "Your timetable could not be loaded.";
    TT.showError(msg, err);
    return;
  }

  /* Build one card per class: the room and the section taught (names from TT.loadNames). */
  function classCard(item, isMakeup) {
    const lines = [
      TT.el("span", { className: "tt-time", text: TT.hhmm(item.start_time) + " – " + TT.hhmm(item.end_time) }),
      TT.el("strong", { text: names.courseLabel(item.course_id) }),
      TT.el("span", { text: "Room: " + names.roomLabel(item.room_id) }),
      TT.el("span", { text: names.sectionLabel(item.section_id) })
    ];
    if (isMakeup) {
      lines.unshift(TT.el("span", { className: "tt-tag", text: "Makeup" }));
      if (item.class_date) lines.push(TT.el("small", { text: "On " + item.class_date }));
      if (item.reason) lines.push(TT.el("small", { text: item.reason }));
    }
    return TT.el("article", { className: "tt-class" + (isMakeup ? " makeup" : "") }, lines);
  }

  // Monday to Friday only: weekend classes are neither shown nor counted.
  const weekdays = TT.DAYS.slice(0, 5);
  const onWeekday = (x) => weekdays.includes(x.day_of_week);
  entries = entries.filter(onWeekday);
  makeups = makeups.filter(onWeekday);

  const all = entries.map((e) => ({ item: e, makeup: false }))
    .concat(makeups.map((m) => ({ item: m, makeup: true })))
    .sort((a, b) => TT.byDayTime(a.item, b.item));

  TT.clear(week);
  weekdays.forEach((day) => {
    const today = all.filter((x) => x.item.day_of_week === day);
    const col = TT.el("section", { className: "tt-day", attrs: { "aria-label": day } }, [
      TT.el("h2", { text: day })
    ]);
    if (!today.length) col.appendChild(TT.el("p", { className: "tt-free", text: "No classes" }));
    today.forEach((x) => col.appendChild(classCard(x.item, x.makeup)));
    week.appendChild(col);
  });

  if (stats["My Weekly Classes"]) stats["My Weekly Classes"].textContent = String(entries.length);

  const who = me.name;
  summary.textContent = who + ": " + entries.length + " weekly class" + (entries.length === 1 ? "" : "es") +
    (makeups.length ? " and " + makeups.length + " makeup class" + (makeups.length === 1 ? "" : "es") : "") + ".";
})();
