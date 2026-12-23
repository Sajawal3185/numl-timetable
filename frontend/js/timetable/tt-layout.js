/* ==========================================================================
   tt-layout.js  -  login guard, role guard and nav for every timetable page.

   Every page calls:   const me = await TT.init({ allowed: ["teacher", "hod", "coordinator"] });
   and stops if `me` is null. init() does, in this order:
     1. No token          -> go to the timetable login (nothing else runs).
     2. GET /api/auth/me  -> the SERVER says who we are. A 401 makes tt-api.js
                             clear the token and go to the login, so a
                             hand-made localStorage value never gets further.
     3. Draw the nav for that role (only links that role may open).
     4. Role not allowed  -> show a refusal card and return null. The page's
                             <main> stays hidden and its data is never loaded.
     5. Otherwise         -> show <main>, start the bell, return the profile.

   The role check here is only about what to SHOW. The backend checks the role
   again on every request (403), which is the check that actually protects data.
   ========================================================================== */
(function () {
  "use strict";

  const C = window.TT_CONFIG;
  const P = C.PAGES;

  /* Which pages each role may open. The nav, the guard and the README all
     follow this one list. */
  const NAV_ITEMS = [
    { href: P.timetable, label: "My Timetable", roles: ["teacher", "hod", "coordinator"] },
    { href: P.profile, label: "My Profile", roles: ["teacher"] },
    // R33, R40 (web_hod.docx), Q6: everyone who teaches asks for and answers swaps
    { href: P.swaps, label: "Swap Requests", roles: ["teacher", "hod", "coordinator"] },
    { href: P.exemptions, label: "Exemption Requests", roles: ["teacher"] },
    // swaps, makeup and exemption requests to decide (R53)
    { href: P.approvals, label: "Approvals", roles: ["hod", "coordinator", "admin"] },
    { href: P.makeup, label: "Makeup Classes", roles: ["teacher", "hod", "coordinator"] },
    // Not the HOD (Q7, web_hod.docx): no rooms, events, sections or uploads.
    { href: P.emptyRooms, label: "Empty Rooms", roles: ["teacher", "coordinator", "admin"] },
    { href: P.department, label: "Department", roles: ["coordinator", "admin"] },
    { href: P.deptTimetable, label: "Department Timetable", roles: ["hod", "coordinator", "admin"] },
    // R23-R28 (web_hod.docx): the HOD appoints and removes the coordinator.
    // R49 (web_hod.docx): the coordinator's drafts wait here; an admin may decide them too (Q5)
    { href: P.review, label: "Timetable Review", roles: ["hod", "admin"] },
    { href: P.coordinators, label: "Coordinator Management", roles: ["hod"] },
    { href: P.admin, label: "Admin", roles: ["admin"] }
  ];

  const ROLE_LABEL = { student: "Student", teacher: "Teacher", hod: "HOD", coordinator: "Coordinator", admin: "Admin" };

  /* ---- DOM helpers ------------------------------------------------------
     el() only ever sets textContent, never innerHTML, so a course title or a
     notification message like "<img onerror=...>" is shown as plain text. */
  function el(tag, props, children) {
    const node = document.createElement(tag);
    const p = props || {};
    if (p.className) node.className = p.className;
    if (p.text !== undefined && p.text !== null) node.textContent = String(p.text);
    if (p.attrs) Object.keys(p.attrs).forEach((k) => node.setAttribute(k, p.attrs[k]));
    (children || []).forEach((c) => { if (c) node.appendChild(c); });
    return node;
  }

  function clear(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  /* Backend times are "08:30:00"; the UI always shows "08:30". */
  const hhmm = (t) => (t ? String(t).slice(0, 5) : "");

  /* The API sends times in UTC with no zone: "2026-12-15T07:50:12". Show them
     in Pakistan time (UTC+5, no daylight saving): "2026-12-15 12:50".
     A time that already names its zone (Z or +05:00) is read as it says. */
  const PK_OFFSET_MS = 5 * 60 * 60 * 1000;
  const when = (iso) => {
    if (!iso) return "";
    const s = String(iso);
    const ms = Date.parse(/(Z|[+-]\d\d:?\d\d)$/i.test(s) ? s : s + "Z");
    if (Number.isNaN(ms)) return s.replace("T", " ").slice(0, 16);
    return new Date(ms + PK_OFFSET_MS).toISOString().replace("T", " ").slice(0, 16);
  };

  /* Show a message in a .form-msg element. For a swap 409 the API sends a
     list of conflicts; show each one so the teacher knows what to change. */
  function showMsg(node, text, kind, list) {
    clear(node);
    node.className = "form-msg" + (kind ? " " + kind : "");
    node.appendChild(document.createTextNode(text || ""));
    if (list && list.length) {
      node.appendChild(el("ul", {}, list.map((item) => el("li", { text: item }))));
    }
  }

  /* Error -> message, including the conflicts list of a swap 409. */
  function showError(node, err) {
    const conflicts = err && err.detail && Array.isArray(err.detail.conflicts)
      ? err.detail.conflicts.map((c) => c.detail)
      : null;
    showMsg(node, (err && err.message) || "Something went wrong.", "error", conflicts);
  }

  /* ---- Nav --------------------------------------------------------------- */
  function currentFile() {
    // Netlify's Pretty URLs serve timetable.html at ".../timetable": add the ".html" back.
    const file = window.location.pathname.replace(/\/+$/, "").split("/").pop().toLowerCase();
    return !file || file.includes(".") ? file : file + ".html";
  }

  function renderNav(me) {
    let nav = document.getElementById("ttNav");
    if (!nav) {
      nav = el("nav", { className: "tt-nav", attrs: { id: "ttNav" } });
      document.body.insertBefore(nav, document.body.firstChild);
    }
    clear(nav);
    nav.setAttribute("aria-label", "Timetable navigation");

    // Text logo. It replaces the header's own "Back to NUML Archive" line,
    // which is hidden on pages that have this nav. Only an admin uses both
    // apps: the Archive answers 403 to teachers, HODs and coordinators (#140),
    // so their logo stays in the Timetable and leads to their start page.
    const toArchive = me.role === "admin";
    const logo = toArchive
      ? el("a", { className: "tt-logo", attrs: { href: P.archive, "aria-label": "Back to the home page" } }, [
        el("span", { className: "tt-logo-arrow", text: "←", attrs: { "aria-hidden": "true" } }),
        document.createTextNode(" NUML "),
        el("span", { className: "tt-logo-accent", text: "Home" })
      ])
      : el("a", { className: "tt-logo", attrs: { href: C.START_PAGE[me.role] || P.timetable, "aria-label": "NUML Timetable, your start page" } }, [
        document.createTextNode("NUML "),
        el("span", { className: "tt-logo-accent", text: "Timetable" })
      ]);
    const back = document.querySelector(".page-head > .back-link");
    if (back) back.hidden = true;

    // Then two groups: the page links, and who is logged in + bell + Log out
    // (far right on a laptop, next to the logo on a phone; see .tt-nav in app.css).
    const links = el("div", { className: "tt-nav-links" });
    const here = currentFile();
    NAV_ITEMS.filter((item) => item.roles.includes(me.role)).forEach((item) => {
      const a = el("a", { text: item.label, attrs: { href: item.href } });
      if (item.href === here) {
        a.classList.add("active");
        a.setAttribute("aria-current", "page");
      }
      links.appendChild(a);
    });

    // The bell lives here; tt-bell.js fills it. If that script is not on the
    // page the nav still works.
    const bellSlot = el("div", { className: "tt-bell-wrap", attrs: { id: "ttBellSlot" } });

    const out = el("button", { className: "tt-logout", text: "Log out", attrs: { type: "button" } });
    out.addEventListener("click", logout);

    nav.appendChild(logo);
    nav.appendChild(links);
    nav.appendChild(el("div", { className: "tt-nav-end" }, [
      el("span", { className: "who", text: me.name + " · " + (ROLE_LABEL[me.role] || me.role) }),
      bellSlot,
      out
    ]));

    // The bar is fixed at the top of the screen, so the page needs room under
    // it. Its height changes with the screen width (one or two rows), so it is
    // measured and handed to the CSS as --tt-nav-h.
    const setHeight = () => document.documentElement.style.setProperty("--tt-nav-h", nav.offsetHeight + "px");
    setHeight();
    if (window.ResizeObserver) new ResizeObserver(setHeight).observe(nav);
    else window.addEventListener("resize", setHeight);

    return bellSlot;
  }

  /* Logout clears the token only. There is no profile in storage to clear,
     because none is ever saved. */
  function logout() {
    if (window.TTBell) window.TTBell.stop();
    window.TTApi.clearToken();
    window.location.replace(P.login);
  }

  function renderRefusal(gate, me) {
    clear(gate);
    const start = C.START_PAGE[me.role];
    gate.appendChild(el("section", { className: "tt-card", attrs: { role: "alert" } }, [
      el("h2", { text: "This page is not available for your role" }),
      el("p", { text: "You are logged in as " + (ROLE_LABEL[me.role] || me.role) + ". This page is only for: " +
        (gate.dataset.allowed || "other roles") + "." }),
      start ? el("a", { className: "btn solid", text: "Go to your start page", attrs: { href: start } }) : null
    ]));
  }

  function renderGateError(gate, err) {
    clear(gate);
    const msg = el("p", { className: "form-msg error" });
    showError(msg, err);
    gate.appendChild(el("section", { className: "tt-card", attrs: { role: "alert" } }, [
      el("h2", { text: "Could not load your account" }), msg
    ]));
  }

  /* ---- The guard every page calls ---------------------------------------- */
  async function init(options) {
    const allowed = options.allowed;
    const gate = document.getElementById("ttGate");
    const main = document.getElementById("ttMain");

    if (!window.TTApi.getToken()) {
      window.location.replace(P.login);
      return null;
    }

    let me;
    try {
      me = await window.TTApi.request("GET", "/api/auth/me");
    } catch (err) {
      if (err.status !== 401) renderGateError(gate, err);   // 401 is already redirecting
      return null;
    }

    if (me.role === "student") {   // the Timetable is for staff: their week is in the Archive
      window.TTApi.studentToArchive(me);
      return null;
    }

    const bellSlot = renderNav(me);

    if (!allowed.includes(me.role)) {
      gate.dataset.allowed = allowed.map((r) => ROLE_LABEL[r] || r).join(", ");
      renderRefusal(gate, me);
      return null;
    }

    gate.hidden = true;
    main.hidden = false;
    if (window.TTBell) window.TTBell.start(bellSlot);
    return me;
  }

  /* Small shared lookups. The timetable API returns ids only, so every page
     resolves names from /api/courses, /api/rooms, /api/sections and
     /api/teachers. The last two exist only on the PHP backend: if they fail
     (FastAPI answers 404), sections and teachers fall back to "#id" instead
     of breaking the page. */
  async function loadNames() {
    const optional = (path) => window.TTApi.request("GET", path).catch(() => []);
    const [courses, rooms, sections, teachers] = await Promise.all([
      window.TTApi.request("GET", "/api/courses", { query: { limit: 500 } }),
      window.TTApi.request("GET", "/api/rooms", { query: { limit: 500 } }),
      optional("/api/sections"),
      optional("/api/teachers")
    ]);
    const courseById = new Map(courses.map((c) => [c.id, c]));
    const roomById = new Map(rooms.map((r) => [r.id, r]));
    const sectionById = new Map(sections.map((s) => [s.id, s]));
    const teacherById = new Map(teachers.map((t) => [t.id, t]));
    return {
      course: (id) => courseById.get(id) || null,
      courseLabel: (id) => {
        const c = courseById.get(id);
        return c ? c.code + " " + c.title : "Course #" + id;
      },
      courseCode: (id) => { const c = courseById.get(id); return c ? c.code : "Course #" + id; },
      roomLabel: (id) => {
        if (id == null) return "No room";
        const r = roomById.get(id);
        return r ? r.name : "Room #" + id;
      },
      sectionLabel: (id) => { const s = sectionById.get(id); return s ? s.name : "Section #" + id; },
      teacherLabel: (id) => {
        if (id == null) return "No teacher";
        const t = teacherById.get(id);
        return t ? t.name : "Teacher #" + id;
      }
    };
  }

  const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
  const dayIndex = (d) => { const i = DAYS.indexOf(d); return i === -1 ? 99 : i; };

  /* Sort by real weekday order (the API sorts day names alphabetically). */
  function byDayTime(a, b) {
    return (dayIndex(a.day_of_week) - dayIndex(b.day_of_week)) || String(a.start_time).localeCompare(String(b.start_time));
  }

  /* One-line description of a timetable entry, used in dropdowns and cards. */
  function entryLabel(e, names) {
    return e.day_of_week.slice(0, 3) + " " + hhmm(e.start_time) + "–" + hhmm(e.end_time) + " · " +
      names.courseCode(e.course_id) + " · " + names.sectionLabel(e.section_id) + " · " + names.roomLabel(e.room_id);
  }

  /* Said when the account has no teacher record (me.teacher_id is null), on
     every page that needs one. Who to ask depends on the role: a coordinator
     is the one who links accounts, so they are not told to ask themselves.
     A record also gets linked on its own when the department's teacher list
     has the same email. */
  function unlinkedHelp(me) {
    return me.role === "coordinator"
      ? "Link it to your record yourself under Department → Staff, or ask an admin."
      : "Your department's coordinator (or an admin) links it on the Department page.";
  }

  /* A swap request's stage (web_hod.docx R35) in words. other: the other
     class's teacher's name. A server without stages (mock mode) sends only
     status. Returns {text, css}: css is the .tt-status colour class. */
  const DECIDER = { coordinator: "the coordinator", hod: "the HOD", admin: "an admin" };
  function swapStage(s, other) {
    const who = other || "the other teacher";
    const waitsFor = DECIDER[s.decider] || "approval";
    switch (s.stage || s.status) {
      case "awaiting_teacher": return { text: "Waiting for " + who + " to accept", css: "pending" };
      case "awaiting_approval":
        return { text: (s.target_accepted_at ? "Accepted by " + who + ", waiting for " : "Waiting for ") + waitsFor, css: "pending" };
      case "pending": return { text: "Pending", css: "pending" };
      case "declined": return { text: "Declined by " + who, css: "rejected" };
      case "approved": return { text: "Approved", css: "approved" };
      case "rejected": return { text: "Rejected", css: "rejected" };
      case "cancelled": return { text: "Cancelled", css: "cancelled" };
      default: return { text: String(s.stage || s.status), css: "" };
    }
  }

  window.TT = {
    init, el, clear, hhmm, when, showMsg, showError, loadNames,
    DAYS, byDayTime, entryLabel, ROLE_LABEL, logout, unlinkedHelp, swapStage, DECIDER
  };
})();
