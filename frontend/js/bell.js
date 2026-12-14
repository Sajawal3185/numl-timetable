/* ==========================================================================
   bell.js  -  the Archive's notification bell (students and admins).
   Load order: common.js, api.js, then this file.

   What people are told (the backend writes the notifications):
     students  their section's classes changed (a swap requested, approved or
               rejected, a makeup class added), and their upload was approved
               or not
     admins    an upload is waiting for review
   The same endpoints as the Timetable's bell (timetable/tt-bell.js):
     GET   /api/notifications/unread-count   every 15 s, only while the tab is
                                             visible (cheap: just {count})
     GET   /api/notifications?limit=20       only when the list is opened
     PATCH /api/notifications/{id}/read      "Mark as read"
     POST  /api/notifications/read-all       "Mark all read"

   Where it goes: the two dashboards have their own header with an empty
   <div id="numlBellSlot">; every other page gets a slot in common.js's nav
   bar, just before the name. Mock mode (no API_BASE) has no notifications,
   so there is no bell. Messages go in with textContent, never innerHTML.
   ========================================================================== */
(function () {
  "use strict";

  const POLL_MS = 15000;
  const SLOW_POLL_MS = 60000;   // after FAILS_BEFORE_SLOW failures in a row
  const FAILS_BEFORE_SLOW = 3;
  const LIST_LIMIT = 20;

  /* A short label for each kind of notification (backend Notification::TYPES),
     and where it leads. A swap or makeup tells the section's students as well
     as the teachers (backend Notifier), so all of them lead to My Timetable.
     An upload's notification keeps only the row's id, not whether it was a
     paper or a material, so uploadPage() reads that from the message. */
  const KINDS = {
    schedule_changed: { label: "Timetable changed", page: "myTimetable" },
    swap_requested: { label: "Class swap requested", page: "myTimetable" },
    swap_approved: { label: "Class moved", page: "myTimetable" },
    swap_rejected: { label: "Class swap rejected", page: "myTimetable" },
    makeup_added: { label: "Makeup class", page: "myTimetable" },
    upload_approved: { label: "Your upload is public", page: "upload" },
    upload_rejected: { label: "Your upload was not approved", page: "upload" },
    upload_pending: { label: "Upload to review", page: "review" }
  };
  const OTHER = { label: "Notification" };   // a type added to the backend later
  const LINK_TEXT = { myTimetable: "Open My Timetable", review: "Open the review page",
    papers: "Open Past Papers", lectures: "Open Lecture Slides" };

  /* The backend writes "Your exam paper "..." was approved" or "Your lecture
     material "..." ..." (UploadReview::decide). Anything else: no link. */
  function uploadPage(message) {
    if (/^Your exam paper\b/.test(message)) return "papers";
    if (/^Your lecture material\b/.test(message)) return "lectures";
    return null;
  }

  let timer = null;
  let failures = 0;
  let slot = null;
  let button = null;
  let badge = null;
  let panel = null;
  let warn = null;

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  /* "2026-12-03T10:15:00" -> "2026-12-03 10:15" (no timezone guessing). */
  const when = (iso) => (iso ? String(iso).replace("T", " ").slice(0, 16) : "");

  function injectStyles() {
    if (document.getElementById("numl-bell-style")) return;
    const style = document.createElement("style");
    style.id = "numl-bell-style";
    style.textContent = `
      .numl-bell-slot{position:relative;display:inline-flex;align-items:center}
      .numl-bell{position:relative;display:inline-flex;align-items:center;justify-content:center;
        width:40px;height:40px;padding:0;border:0;border-radius:10px;background:none;color:inherit;cursor:pointer}
      .numl-nav .numl-bell{color:#222;padding:0}
      .dash-bar .numl-bell{color:#fff}
      .numl-bell:hover{background:rgba(127,127,127,.18)}
      .numl-bell:focus-visible{outline:3px solid #7cc4ff;outline-offset:2px}
      .numl-bell svg{width:22px;height:22px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
      .numl-bell-badge{position:absolute;top:2px;right:0;min-width:18px;height:18px;padding:0 5px;border-radius:9px;
        background:#dc2626;color:#fff;font:700 11px/18px system-ui,sans-serif;text-align:center}
      .numl-bell-warn{position:absolute;bottom:4px;right:4px;width:9px;height:9px;border-radius:50%;
        background:#f59e0b;box-shadow:0 0 0 2px #fff}
      .numl-bell-panel .numl-warn{margin:0 0 8px;color:#b45309;font-size:13px}
      .numl-bell-panel{position:absolute;top:calc(100% + 8px);right:0;z-index:1000;width:min(360px,92vw);max-height:440px;
        overflow:auto;padding:12px;text-align:left;color:#222;background:#fff;border:1px solid #ddd;border-radius:12px;
        box-shadow:0 6px 20px rgba(0,0,0,.15);font:400 14px system-ui,sans-serif}
      .numl-bell-head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin:0 0 8px}
      .numl-bell-head strong{font-size:15px;color:#0b1f4d}
      .numl-bell-panel button.numl-link,.numl-bell-panel a.numl-link{padding:2px 0;border:0;background:none;
        color:#2563eb;font:600 13px system-ui,sans-serif;text-decoration:none;cursor:pointer}
      .numl-bell-panel button.numl-link:disabled{color:#94a3b8;cursor:default}
      .numl-note .numl-link + .numl-link{margin-left:14px}
      .numl-note{padding:10px 8px;border-bottom:1px solid #eee}
      .numl-note:last-child{border-bottom:0}
      .numl-note.unread{background:#f5f8fe;border-radius:8px}
      .numl-note .numl-kind{display:block;margin:0 0 2px;font-size:12px;font-weight:700;color:#0b1f4d}
      .numl-note p{margin:0 0 4px;color:#222}
      .numl-note small{color:#64748b;margin-right:10px}
      .numl-bell-panel .numl-empty,.numl-bell-panel .numl-error{margin:12px 0;color:#64748b}
      .numl-bell-panel .numl-error{color:#dc2626}
      /* Phones: last, so it wins over the .numl-bell-panel rule above (same specificity). */
      @media (max-width:480px){
        .numl-bell-panel{position:fixed;left:8px;right:8px;width:auto;top:var(--numl-bell-top,64px)}
      }
    `;
    document.head.appendChild(style);
  }

  function bellIcon() {
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    ["M18 8a6 6 0 10-12 0c0 7-3 9-3 9h18s-3-2-3-9", "M13.7 21a2 2 0 01-3.4 0"].forEach((d) => {
      const path = document.createElementNS(ns, "path");
      path.setAttribute("d", d);
      svg.appendChild(path);
    });
    return svg;
  }

  function setCount(count) {
    badge.hidden = !count;
    badge.textContent = count > 99 ? "99+" : String(count);
    button.setAttribute("aria-label", count ? "Notifications, " + count + " unread" : "Notifications");
  }

  /* Shown on the bell (a dot, for phones and keyboards too), in its label and
     at the top of the open list. null clears it. */
  let problem = null;
  function setProblem(text) {
    problem = text;
    warn.hidden = !text;
    if (text) button.title = text; else button.removeAttribute("title");
    const label = button.getAttribute("aria-label").replace(/ \(.*\)$/, "");
    button.setAttribute("aria-label", text ? label + " (" + text + ")" : label);
  }

  async function refreshCount() {
    if (!button || document.hidden) return;
    try {
      const data = await window.NUML.api("/api/notifications/unread-count");
      failures = 0;
      setCount(data.count);
      setProblem(null);
    } catch (err) {
      // A 401 is already on its way to the login page. Anything else: keep the
      // old badge, show the dot, and ask less often (see schedule()).
      failures++;
      setProblem("could not check notifications: " + err.message);
      if (err.status === 403) stop();   // this account has no notifications here: asking again won't help
    }
  }

  /* Every 15 s; every 60 s after 3 failures in a row, until one works again. */
  function schedule() {
    timer = window.setTimeout(async () => {
      await refreshCount();
      if (timer) schedule();
    }, failures >= FAILS_BEFORE_SLOW ? SLOW_POLL_MS : POLL_MS);
  }

  /* One error line at a time: a new one replaces the last. */
  function showError(err) {
    panel.querySelectorAll(".numl-error").forEach((n) => n.remove());
    panel.appendChild(el("p", "numl-error", err.message || "Something went wrong."));
  }

  async function markRead(id) {
    try {
      await window.NUML.api("/api/notifications/" + encodeURIComponent(id) + "/read", { method: "PATCH" });
    } catch (err) {
      showError(err);
      return;
    }
    await Promise.all([loadList(), refreshCount()]);
  }

  async function markAllRead() {
    try {
      await window.NUML.api("/api/notifications/read-all", { method: "POST" });
    } catch (err) {
      showError(err);
      return;
    }
    await Promise.all([loadList(), refreshCount()]);
  }

  function linkFor(kind, message) {
    const key = kind.page === "upload" ? uploadPage(String(message || "")) : kind.page;
    const page = key && window.NUML.PAGES[key];
    if (!page) return null;
    if (key === "review" && !window.NUML.isAdmin(window.NUML.getUser())) return null;
    if (key === "myTimetable" && window.NUML.isAdmin(window.NUML.getUser())) return null;
    const a = el("a", "numl-link", LINK_TEXT[key]);
    a.href = page;
    return a;
  }

  function renderList(items) {
    panel.replaceChildren();
    const all = el("button", "numl-link", "Mark all read");
    all.type = "button";
    all.disabled = !items.some((n) => !n.is_read);
    all.addEventListener("click", markAllRead);
    const head = el("div", "numl-bell-head");
    head.append(el("strong", null, "Notifications"), all);
    panel.appendChild(head);
    if (problem) panel.appendChild(el("p", "numl-warn", "The count may be out of date: " + problem + "."));

    if (!items.length) {
      panel.appendChild(el("p", "numl-empty", "No notifications yet."));
      return;
    }
    items.forEach((n) => {
      const kind = KINDS[n.type] || OTHER;
      const row = el("div", "numl-note" + (n.is_read ? "" : " unread"));
      row.appendChild(el("span", "numl-kind", kind.label));
      row.appendChild(el("p", null, n.message));
      row.appendChild(el("small", null, when(n.created_at)));
      if (!n.is_read) {
        const read = el("button", "numl-link", "Mark as read");
        read.type = "button";
        read.addEventListener("click", () => markRead(n.id));
        row.appendChild(read);
      }
      const link = linkFor(kind, n.message);
      if (link) {
        row.appendChild(document.createTextNode(" "));
        row.appendChild(link);
      }
      panel.appendChild(row);
    });
  }

  async function loadList() {
    try {
      renderList(await window.NUML.api("/api/notifications?limit=" + LIST_LIMIT));
    } catch (err) {
      panel.replaceChildren();
      showError(err);
    }
  }

  function toggle(open) {
    if (open) {
      // On a phone the list is fixed to the screen's sides (CSS), just under the bell.
      document.documentElement.style.setProperty("--numl-bell-top", Math.round(button.getBoundingClientRect().bottom + 8) + "px");
    }
    panel.hidden = !open;
    button.setAttribute("aria-expanded", String(open));
    if (open) loadList();
  }

  /* The dashboards bring their own slot; the other pages get one in the nav bar. */
  function findSlot() {
    const own = document.getElementById("numlBellSlot");
    if (own) return own;
    const nav = document.querySelector(".numl-nav");
    if (!nav) return null;
    const made = el("span");
    made.id = "numlBellSlot";
    nav.insertBefore(made, nav.querySelector(".who") || nav.querySelector("button"));
    return made;
  }

  function start() {
    if (timer) return;
    slot = findSlot();
    if (!slot) return;
    injectStyles();
    slot.classList.add("numl-bell-slot");

    button = el("button", "numl-bell");
    button.type = "button";
    // A disclosure (aria-expanded + aria-controls), not a popup menu or a dialog:
    // the list is an ordinary region after the button, reached with Tab.
    button.setAttribute("aria-expanded", "false");
    button.setAttribute("aria-controls", "numlBellPanel");
    button.setAttribute("aria-label", "Notifications");
    button.appendChild(bellIcon());
    badge = el("span", "numl-bell-badge");
    badge.setAttribute("aria-hidden", "true");
    badge.hidden = true;
    button.appendChild(badge);
    warn = el("span", "numl-bell-warn");
    warn.setAttribute("aria-hidden", "true");   // the label says it
    warn.hidden = true;
    button.appendChild(warn);
    panel = el("div", "numl-bell-panel");
    panel.id = "numlBellPanel";
    panel.setAttribute("role", "region");
    panel.setAttribute("aria-label", "Notifications");
    panel.hidden = true;
    slot.append(button, panel);

    button.addEventListener("click", () => toggle(panel.hidden));
    document.addEventListener("click", (e) => { if (!panel.hidden && !slot.contains(e.target)) toggle(false); });
    document.addEventListener("keydown", (e) => {
      if (e.key !== "Escape" || panel.hidden) return;
      toggle(false);
      button.focus();   // back to the bell, wherever focus was in the list
    });
    document.addEventListener("visibilitychange", () => { if (!document.hidden && timer) refreshCount(); });

    refreshCount();
    schedule();
  }

  /* No more asking: on logout (common.js) and after a 403. */
  function stop() {
    if (timer) window.clearTimeout(timer);
    timer = null;
  }

  function init() {
    const N = window.NUML;
    if (!N || !N.api || !N.API_BASE) return;     // no api.js, or mock mode: no notifications
    if (!N.getUser() || !N.getToken()) return;   // logged out: common.js is sending them to the login
    start();
  }

  // After common.js's own DOMContentLoaded work, which builds the nav bar.
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }

  window.NUMLBell = { refreshCount, stop };
})();
