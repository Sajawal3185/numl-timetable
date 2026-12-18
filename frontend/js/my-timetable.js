/* ==========================================================================
   my-timetable.js  -  my-timetable.html (students). Needs common.js, api.js.

   The student's week, inside the Archive with the SAME login: the Archive's
   token works on the timetable endpoints too (one backend, one account), so
   there is no second login and no second session. Students can only READ
   these endpoints; every write needs a staff role (backend routes).

     GET /api/auth/me                         -> their section_id (fresh, in case an admin changed it)
     GET /api/timetable?section_id=<id>       -> weekly classes
     GET /api/makeup?section_id=<id>          -> makeup classes (the API returns "scheduled" ones only)
     GET /api/courses, /api/rooms, /api/sections, /api/teachers -> names (the
         timetable answers with ids only, as tt-layout.js loadNames does)
     GET /api/departments                     -> the section picker's groups
     PUT /api/auth/me/section {section_id}    -> "Your section": the one picked at
         signup can be wrong, or a demo section the department's real timetable
         replaced. Any section; the backend moves the student to its department.

   Makeups dated in THIS week (Monday to Sunday, including days already gone)
   go into the week grid; later ones are listed under "Upcoming makeups";
   earlier weeks' are left out. A dated makeup goes in its DATE's column (the
   backend now refuses a class_date that isn't on day_of_week, but older rows
   may disagree). Only "scheduled" ones are shown, should the API ever send others.

   Names: /api/sections and /api/teachers return every row (not paged);
   /api/courses and /api/rooms are paged (default 100, at most 500), so they
   are asked for 500. A list that fails, or comes back full, is noted under
   the week ("Some names could not be loaded"), so "Teacher #4" never shows
   without a word.

   Names go in with textContent, never innerHTML.
   ========================================================================== */
(async function () {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const summary = $("ttSummary");
  const msg = $("ttMsg");
  const week = $("ttWeek");

<<<<<<< Updated upstream
const DAYS = ["Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"]; // Sunday removed
const WEEKDAYS = DAYS.slice(0, 5);

// known: accept Saturday again
const known = (x) => DAYS.includes(x.day_of_week);

// later makeups: don't filter by WEEKDAYS
const later = shown.filter((m) => dateOf(m) > weekEnd)
  .sort(/* same as before */);

// columns: Mon–Fri always, Saturday only if it has a class
const shownDays = DAYS.filter((d) =>
  WEEKDAYS.includes(d) || all.some((x) => x.item.day_of_week === d));
shownDays.forEach((day) => { ... });
=======
  const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]; // Sunday is never shown
const dayIndex = (d) => { const i = DAYS.indexOf(d); return i === -1 ? 99 : i; };
const hhmm = (t) => (t ? String(t).slice(0, 5) : "");
>>>>>>> Stashed changes

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  // Shows `text` in the summary (and an error below it if any). A caller that
  // wants a link adds it to the summary afterwards: textContent here would wipe it.
  function fail(text, isError) {
    summary.textContent = text;
    msg.textContent = isError || "";
    msg.className = "form-msg" + (isError ? " error" : "");
  }

  /* Local dates, not UTC: at 2 a.m. in Pakistan, UTC is still yesterday. */
  function localDate(d) {
    return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  }
  // The browser's own date on purpose: class_date is a plain date ("2026-12-09")
  // that the person booking typed in Pakistan, with no time or zone to convert,
  // and the students are in Pakistan too. (The test seed writes dates with the
  // server's clock, UTC: frontend-tests/README.md says to run both on one TZ.)
  const now = new Date();
  const todayName = DAYS[(now.getDay() + 6) % 7];   // getDay(): 0 = Sunday
  const todayDate = localDate(now);
  // This week: Monday to Sunday, the week today is in.
  const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - ((now.getDay() + 6) % 7));
  const weekStart = localDate(monday);
  const weekEnd = localDate(new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + 6));
  const dateOf = (m) => (m.class_date ? String(m.class_date).slice(0, 10) : "");   // a datetime would still compare
  // The weekday of a "2026-12-09" date, read as a local date (not UTC midnight).
  function weekdayOf(ymd) {
    const [y, mo, d] = ymd.split("-").map(Number);
    return DAYS[(new Date(y, mo - 1, d).getDay() + 6) % 7];
  }

  if (!NUML.API_BASE) {
    fail("Demo mode: your timetable needs the real backend. Set API_BASE in js/api.js.");
    return;
  }

  function staffOnly() {
    const a = el("a", null, "Open the Timetable →");
    a.href = NUML.PAGES.timetableLogin;
    fail("This page shows a student's section timetable. Staff and admins use the Timetable app. ");
    summary.appendChild(a);
  }

  /* "Your section": every section, grouped by department, the student's own
     chosen. Saving reloads the page, which then shows the new section's week.
     If the lists can't load, the picker stays hidden and the week still shows. */
  async function sectionPicker(current) {
    const form = $("ttSectionForm"), select = $("ttSection"), save = $("ttSectionSave"), note = $("ttSectionMsg");
    let list, depts;
    try {
      [list, depts] = await Promise.all([NUML.api("/api/sections"), NUML.api("/api/departments").catch(() => [])]);
    } catch (err) {
      return;
    }
    if (!Array.isArray(list) || !list.length) return;
    const deptName = new Map((Array.isArray(depts) ? depts : []).map((d) => [d.id, d.name]));
    const option = (value, text) => { const o = el("option", null, text); o.value = value; return o; };

    select.replaceChildren();
    if (current == null || !list.some((s) => s.id === current)) select.appendChild(option("", "Choose your section"));
    const groups = new Map();   // department -> its sections, in the API's order (by name)
    list.forEach((s) => {
      if (!groups.has(s.department_id)) groups.set(s.department_id, []);
      groups.get(s.department_id).push(s);
    });
    [...groups.keys()]
      .sort((a, b) => String(deptName.get(a) || "").localeCompare(String(deptName.get(b) || "")))
      .forEach((id) => {
        const group = el("optgroup");
        group.label = deptName.get(id) || "Department #" + id;
        groups.get(id).forEach((s) => group.appendChild(option(String(s.id), s.name)));
        select.appendChild(group);
      });
    select.value = current != null && list.some((s) => s.id === current) ? String(current) : "";

    const changed = () => select.value !== "" && Number(select.value) !== current;
    select.addEventListener("change", () => {
      save.disabled = !changed();
      note.textContent = "";
      note.className = "form-msg";
    });
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (!changed()) return;
      const name = select.options[select.selectedIndex].textContent;
      save.disabled = select.disabled = true;
      note.className = "form-msg";
      note.textContent = "Saving…";
      try {
        NUML.setUser(await NUML.api("/api/auth/me/section", { method: "PUT", body: { section_id: Number(select.value) } }));
      } catch (err) {
        select.disabled = false;
        save.disabled = !changed();
        note.className = "form-msg error";
        note.textContent = "Not changed: " + err.message;
        return;
      }
      note.className = "form-msg ok";
      note.textContent = "Your section is now " + name + ". Loading its week…";
      window.location.reload();
    });
    form.hidden = false;
  }

  const user = NUML.getUser();
  if (user && user.role !== "student") {
    staffOnly();
    return;
  }

  let me;
  try {
    me = await NUML.api("/api/auth/me");
    NUML.setUser(me);   // keeps the saved role and section up to date
  } catch (err) {
    fail("Your timetable could not be loaded.", err.message);
    return;
  }
  // The saved user can be out of date (an admin changed the role): the server's answer decides.
  if (me.role !== "student") {
    staffOnly();
    return;
  }
  sectionPicker(me.section_id);   // on its own: the week loads meanwhile
  if (me.section_id == null) {
    fail("No timetable to show.", "Your account has no section yet. Choose it below.");
    return;
  }

  const section = me.section_id;
  // Names only. If a list fails, or a course is past the first 500, the card shows
  // "Course #12" instead of breaking the page: on purpose, the week still shows,
  // with a note under it (namesMissing).
  const PAGE_MAX = 500;
  let namesMissing = false;
  const optional = (p, paged) => NUML.api(p)
    .then((list) => {
      // A 200 that isn't a list (say {}) is a failed list too: noted, never thrown.
      if (!Array.isArray(list)) { namesMissing = true; return []; }
      if (paged && list.length >= PAGE_MAX) namesMissing = true;
      return list;
    })
    .catch(() => { namesMissing = true; return []; });
  let entries, makeups, courses, rooms, sections, teachers;
  try {
    [entries, makeups, courses, rooms, sections, teachers] = await Promise.all([
      NUML.api("/api/timetable?section_id=" + encodeURIComponent(section) + "&limit=2000"),
      NUML.api("/api/makeup?section_id=" + encodeURIComponent(section)),
      optional("/api/courses?limit=" + PAGE_MAX, true),
      optional("/api/rooms?limit=" + PAGE_MAX, true),
      optional("/api/sections"),
      optional("/api/teachers")
    ]);
  } catch (err) {
    fail("Your timetable could not be loaded.", err.message);
    return;
  }

  const byId = (list) => new Map((Array.isArray(list) ? list : []).map((x) => [x.id, x]));
  const courseById = byId(courses), roomById = byId(rooms), sectionById = byId(sections), teacherById = byId(teachers);
  const course = (id) => { const c = courseById.get(id); return c ? c.code + " " + c.title : "Course #" + id; };
  const room = (id) => (id == null ? "No room" : (roomById.get(id) || {}).name || "Room #" + id);
  const teacher = (id) => (id == null ? "No teacher" : (teacherById.get(id) || {}).name || "Teacher #" + id);
  const sectionName = (sectionById.get(section) || {}).name || "Section #" + section;

  // This week's makeups go into the grid, from Monday on (one earlier this week
  // stays in its day's column, like the weekly classes do); later ones are listed
  // below it, so a makeup three weeks away isn't shown as this Wednesday's class.
  // One with no date (class_date is optional) holds its room every week, as the
  // backend counts it (GET /api/rooms/empty), so it is in the grid every week and
  // its card says "every <day>, no date set".
  const shown = (Array.isArray(makeups) ? makeups : [])
    // Only scheduled ones. Both backends always send status (NOT NULL, default
    // "scheduled") and GET /api/makeup returns only scheduled ones, so one without
    // a status would be a broken answer: left out, not guessed at.
    .filter((m) => m.status === "scheduled")
    .map((m) => (dateOf(m) ? { ...m, day_of_week: weekdayOf(dateOf(m)) } : m));   // the date decides the column
<<<<<<< Updated upstream
  const thisWeek = shown.filter((m) => !dateOf(m) || (dateOf(m) >= weekStart && dateOf(m) <= weekEnd));
  const later = shown.filter((m) => WEEKDAYS.includes(m.day_of_week) && dateOf(m) > weekEnd)
    .sort((a, b) => dateOf(a).localeCompare(dateOf(b)) || String(a.start_time).localeCompare(String(b.start_time)));

  // A day name the grid doesn't know would be dropped from it; it isn't counted either.
  const known = (x) => WEEKDAYS.includes(x.day_of_week);
=======
 const later = shown.filter((m) => dateOf(m) > weekEnd)
  .sort((a, b) => dateOf(a).localeCompare(dateOf(b)) || String(a.start_time).localeCompare(String(b.start_time)));

// A day name the grid doesn't know (Sunday, or a typo) is dropped from it and isn't counted.
const known = (x) => DAYS.includes(x.day_of_week);
>>>>>>> Stashed changes
  const weekly = entries.filter(known);
  const all = weekly.map((e) => ({ item: e, makeup: false }))
    .concat(thisWeek.filter(known).map((m) => ({ item: m, makeup: true })))
    .sort((a, b) => (dayIndex(a.item.day_of_week) - dayIndex(b.item.day_of_week)) ||
      String(a.item.start_time).localeCompare(String(b.item.start_time)));

  function card(x) {
    const item = x.item;
    const box = el("article", "tt-class" + (x.makeup ? " makeup" : ""));
    if (x.makeup) box.appendChild(el("span", "tt-tag", "Makeup"));
    box.appendChild(el("span", "tt-time", hhmm(item.start_time) + " – " + hhmm(item.end_time)));
    box.appendChild(el("strong", null, course(item.course_id)));
    box.appendChild(el("span", null, "Room: " + room(item.room_id)));
    box.appendChild(el("span", null, teacher(item.teacher_id)));
    if (x.makeup) box.appendChild(el("small", null, dateOf(item) ? "On " + item.day_of_week + " " + dateOf(item)
      : "Every " + item.day_of_week + " (no date set)"));
    if (x.makeup && item.reason) box.appendChild(el("small", null, item.reason));
    return box;
  }

<<<<<<< Updated upstream
  week.replaceChildren();
  WEEKDAYS.forEach((day) => {
=======
  // Monday to Friday always; Saturday and Sunday only when they have classes or are today.
  const shownDays = DAYS.filter((d) => d === todayName || all.some((x) => x.item.day_of_week === d) || dayIndex(d) < 5);

week.replaceChildren();
shownDays.forEach((day) => {
>>>>>>> Stashed changes
    const col = el("section", "tt-day" + (day === todayName ? " today" : ""));
    col.setAttribute("aria-label", day);
    col.appendChild(el("h2", null, day === todayName ? day + " (today)" : day));
    const list = all.filter((x) => x.item.day_of_week === day);
    if (!list.length) col.appendChild(el("p", "tt-free", "No classes"));
    list.forEach((x) => col.appendChild(card(x)));
    week.appendChild(col);
  });

  // "Today" at the top: today's classes (a makeup only on its own date).
  const todays = all.filter((x) => x.item.day_of_week === todayName &&
    (!x.makeup || !dateOf(x.item) || dateOf(x.item) === todayDate));
  const todayList = $("ttTodayList");
  todayList.replaceChildren();
  if (todays.length) todays.forEach((x) => todayList.appendChild(card(x)));
  else todayList.appendChild(el("p", "tt-free", "No classes today."));
  $("ttToday").hidden = false;

  // Makeups after this week, by date.
  const upcomingBox = $("ttUpcoming");
  if (later.length) {
    const list = $("ttUpcomingList");
    list.replaceChildren();
    later.forEach((m) => list.appendChild(card({ item: m, makeup: true })));
    upcomingBox.hidden = false;
  } else {
    upcomingBox.hidden = true;
  }

  const makeupCount = all.filter((x) => x.makeup).length;
  summary.textContent = sectionName + ": " + weekly.length + " weekly class" + (weekly.length === 1 ? "" : "es") +
    (makeupCount ? " and " + makeupCount + " makeup class" + (makeupCount === 1 ? "" : "es") + " this week" : "") +
    (later.length ? "; " + later.length + " later" : "") + ".";
  msg.textContent = namesMissing
    ? "Some names could not be loaded, so a few cards show a number (like \"Teacher #4\") instead. Reload to try again."
    : "";
  msg.className = "form-msg";
})();
