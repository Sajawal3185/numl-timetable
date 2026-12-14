/* ==========================================================================
   common.js  -  shared session + navigation for every page of the portal.

   WHY THIS FILE EXISTS
   - Before: each page decided on its own where to go, login never saved the
     user, and no page linked back to the dashboard. Result: login -> dashboard
     -> bounced back to login (dashboard.js found no "numlUser").
   - Now: ONE place knows the page filenames, the session, and the nav bar.

   LOAD ORDER (every page): <script src="common.js"></script> FIRST (no defer),
   then api.js if the page calls the backend, then the page's own script.
   Everything is wrapped in an IIFE and exposed as window.NUML, so it cannot
   clash with the top-level `const $` / `SUBJECTS` that pastpaper.js and
   lecture.js already declare.
   ========================================================================== */
(function () {
  "use strict";

  /* ---- 1. Page map: the ONLY place filenames live. Rename here if yours differ. ---- */
  const PAGES = {
    home: "index.html",
    login: "login.html",
    adminLogin: "admin-login.html",
    signup: "signup.html",
    forgot: "forgot-password.html",
    dashboard: "dashboard.html",
    adminDashboard: "admin-dashboard.html",
    papers: "pastpapers.html",
    lectures: "lecture.html",
    resources: "tools-resources.html",
    gpa: "gpacal.html",
    review: "review-uploads.html",
    students: "admin-students.html",
    myTimetable: "my-timetable.html",
    timetableLogin: "timetable/timetable-login.html"   // the Timetable app (staff); relative to html/
  };

  /* Pages that work WITHOUT being logged in. Everything else is protected. */
  const PUBLIC_PAGES = [PAGES.home, PAGES.login, PAGES.adminLogin, PAGES.signup, PAGES.forgot];

  /* Admin-only pages: logged out there, you go to the ADMIN login. */
  const ADMIN_PAGES = [PAGES.adminDashboard, PAGES.review, PAGES.students];

  /* Links shown in the nav bar / dashboard quick-links, in this order. */
  const NAV_ITEMS = [
    { href: PAGES.dashboard, label: "Dashboard", desc: "Your home page" },
    { href: PAGES.papers, label: "Past Papers", desc: "Search and upload midterm / final papers" },
    { href: PAGES.lectures, label: "Lecture Slides", desc: "Browse slides by subject and year" },
    { href: PAGES.resources, label: "Software Resources", desc: "Download tools and setup steps" },
    { href: PAGES.gpa, label: "GPA Calculator", desc: "Semester GPA and cumulative CGPA" },
    { href: PAGES.myTimetable, label: "My Timetable", desc: "Your section's week", studentsOnly: true }
  ];

  const USER_KEY = "numlUser";          // same key dashboard.js already reads
  const TOKEN_KEY = "numlToken";        // same key api.js uses
  const PROFILES_KEY = "numlProfiles";  // name/department saved at signup (NO passwords)
  const MIN_PASSWORD = 8;               // login and signup used 6 and 8; one rule now

  /* f = fall, s = spring, 2-digit year, numeric system id */
  const EMAIL_PATTERN = /^numl-([fs])(\d{2})-(\d+)@numls\.edu\.pk$/i;

  /* ---- 2. Small helpers ---- */
  function currentPage() {
    // "/site/Dashboard.html?x=1" -> "dashboard.html"; bare "/" -> "index.html".
    // Netlify's Pretty URLs rewrite links to "/html/signup" and serve signup.html
    // there, so a name with no extension gets its ".html" back. Without this, a
    // public page such as signup looked private and sent everyone to the login.
    const file = window.location.pathname.replace(/\/+$/, "").split("/").pop().toLowerCase();
    if (!file) return "index.html";
    return file.includes(".") ? file : file + ".html";
  }

  function readJSON(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (e) {
      return fallback; // corrupted or blocked storage: behave as "nothing saved"
    }
  }

  function parseEmail(email) {
    const m = String(email || "").trim().match(EMAIL_PATTERN);
    if (!m) return null;
    return {
      term: m[1].toLowerCase() === "f" ? "Fall" : "Spring",
      year: "20" + m[2],
      systemId: m[3]
    };
  }

  /* ---- 3. Session ---- */
  function getUser() {
    const u = readJSON(USER_KEY, null);
    return u && u.name ? u : null;
  }

  function setUser(user) {
    localStorage.setItem(USER_KEY, JSON.stringify(user));
  }

  function findProfile(email) {
    return readJSON(PROFILES_KEY, {})[String(email).toLowerCase()] || null;
  }

  function saveProfile(profile) {
    const all = readJSON(PROFILES_KEY, {});
    all[profile.email.toLowerCase()] = profile;
    localStorage.setItem(PROFILES_KEY, JSON.stringify(all));
  }

  /* The Archive is for students and run by the admins (decided 30 Nov / 1 Dec).
     HOD is a Timetable role and no longer reviews Archive uploads. This only
     picks which page to show; the backend checks the role on every admin
     endpoint, because anyone can edit localStorage. */
  const ADMIN_ROLES = ["admin"];

  function isAdmin(user) {
    return !!user && ADMIN_ROLES.includes(user.role);
  }

  /* Start page after login: the admin dashboard for admins,
     the student dashboard for everyone else. */
  function homeFor(user) {
    return isAdmin(user) ? PAGES.adminDashboard : PAGES.dashboard;
  }

  /* The login page that fits: the admin one on admin pages or for an admin,
     the student one everywhere else. */
  function loginPage() {
    return ADMIN_PAGES.includes(currentPage()) || isAdmin(getUser()) ? PAGES.adminLogin : PAGES.login;
  }

  function clearSession() {
    localStorage.removeItem(USER_KEY);
    localStorage.removeItem(TOKEN_KEY);
  }

  function logout() {
    const target = loginPage();   // before the user is forgotten
    if (window.NUMLBell) window.NUMLBell.stop();   // no count requests while the login page loads
    clearSession();
    window.location.href = target;
  }

  /* Who has Archive pages at all. A teacher's or HOD's session saved before the
     Archive became students + admins only (an old login, another tab) would
     only get 403s from the server here (review of #133). */
  const ARCHIVE_ROLES = ["student", "admin"];

  /* Protected page + no session -> login. replace() so Back does not loop.
     A staff session is dropped and sent to the student login, which points
     them to the Timetable (?staff=1). Only the Archive's own keys go: the
     Timetable's session (ttAuthToken) is not touched. */
  function requireLogin() {
    const user = getUser();
    if (!user || !localStorage.getItem(TOKEN_KEY)) {
      window.location.replace(loginPage());
      return false;
    }
    if (!ARCHIVE_ROLES.includes(user.role)) {
      clearSession();
      window.location.replace(PAGES.login + "?staff=1");
      return false;
    }
    return true;
  }

  /* ---- 4. Navigation UI (built with DOM calls, never innerHTML) ---- */
  function injectStyles() {
    if (document.getElementById("numl-nav-style")) return;
    const style = document.createElement("style");
    style.id = "numl-nav-style";
    style.textContent = `
      .numl-nav{display:flex;flex-wrap:wrap;align-items:center;gap:6px;padding:10px 16px;
        background:#fff;border-bottom:1px solid #ddd;font:500 14px system-ui,sans-serif}
      .numl-nav a,.numl-nav button{padding:8px 12px;border-radius:8px;color:#222;text-decoration:none;
        background:none;border:0;font:inherit;cursor:pointer}
      .numl-nav a:hover,.numl-nav button:hover{background:#f0f0f0}
      .numl-nav a.active{background:#222;color:#fff}
      .numl-nav .spacer{flex:1}
      .numl-nav .who{color:#666;padding:0 8px}
      .numl-quick{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px;margin:20px 0}
      .numl-quick a{display:block;padding:16px;border:1px solid #ddd;border-radius:12px;
        color:inherit;text-decoration:none;background:#fff}
      .numl-quick a:hover{border-color:#222}
      .numl-quick strong{display:block;margin-bottom:4px}
      .numl-quick span{font-size:13px;color:#666}
    `;
    document.head.appendChild(style);
  }

  function renderNav() {
    if (document.querySelector(".numl-nav")) return; // never add twice
    injectStyles();

    const here = currentPage();
    const nav = document.createElement("nav");
    nav.className = "numl-nav";
    nav.setAttribute("aria-label", "Main navigation");

    // Admins also review student uploads (the backend checks the role).
    // "My Timetable" is a student's section: only students see it (staff and
    // admins have the Timetable app). Admins also get "Review Uploads" and "Students".
    const viewer = getUser();
    const forThem = NAV_ITEMS.filter((i) => !i.studentsOnly || (viewer && viewer.role === "student"));
    const items = isAdmin(viewer)
      ? [...forThem, { href: PAGES.review, label: "Review Uploads" }, { href: PAGES.students, label: "Students" }]
      : forThem;
    items.forEach((item) => {
      const a = document.createElement("a");
      a.href = item.href;
      a.textContent = item.label;
      if (item.href === here) {
        a.classList.add("active");
        a.setAttribute("aria-current", "page");
      }
      nav.appendChild(a);
    });

    const spacer = document.createElement("span");
    spacer.className = "spacer";
    nav.appendChild(spacer);

    const user = getUser();
    if (user) {
      const who = document.createElement("span");
      who.className = "who";
      who.textContent = user.name; // textContent: a name like "<b>" stays text
      nav.appendChild(who);
    }

    const out = document.createElement("button");
    out.type = "button";
    out.textContent = "Log out";
    out.addEventListener("click", logout);
    nav.appendChild(out);

    document.body.insertBefore(nav, document.body.firstChild);
  }

  /* Dashboard -> every other page. Goes into <section id="quickLinks"> if you
     add one in dashboard.html, otherwise into <main>, otherwise <body>. */
  function renderQuickLinks() {
    if (document.querySelector(".numl-quick")) return;
    injectStyles();

    const grid = document.createElement("div");
    grid.className = "numl-quick";

    // Same rule as the nav: "My Timetable" is for students only (review of #134).
    const viewer = getUser();
    NAV_ITEMS.filter((i) => i.href !== PAGES.dashboard && (!i.studentsOnly || (viewer && viewer.role === "student")))
      .forEach((item) => {
      const a = document.createElement("a");
      a.href = item.href;
      const t = document.createElement("strong");
      t.textContent = item.label;
      const d = document.createElement("span");
      d.textContent = item.desc;
      a.append(t, d);
      grid.appendChild(a);
    });

    const host = document.getElementById("quickLinks") || document.querySelector("main") || document.body;
    host.appendChild(grid);
  }

  /* ---- 5. Auto-run on every page that loads this file ---- */
  function init() {
    const here = currentPage();
    if (PUBLIC_PAGES.includes(here)) return;       // login/forgot: nothing to do
    if (!requireLogin()) return;                   // bounce to login, stop here
    // An admin's home is the admin dashboard (their account is not a student's)
    if (here === PAGES.dashboard && isAdmin(getUser())) {
      window.location.replace(PAGES.adminDashboard);
      return;
    }
    // Both dashboards have their own header + side menu
    if (here !== PAGES.dashboard && here !== PAGES.adminDashboard) renderNav();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }

  window.NUML = {
    PAGES, MIN_PASSWORD, EMAIL_PATTERN,
    parseEmail, getUser, setUser, findProfile, saveProfile,
    logout, clearSession, loginPage, requireLogin, renderQuickLinks, isAdmin, homeFor
  };
})();