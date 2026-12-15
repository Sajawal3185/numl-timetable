/* ==========================================================================
   tt-coordinator.js  -  coordinator.html: the coordinator's dashboard.

   The coordinator's work, as seven buttons (every one opens an existing page):
     Upload          department.html#uploads    timetable + teachers/courses/sections/rooms lists
     Manage Staff    department.html#staff      link teachers, set the HOD, fix names
     Swap Approvals  swap-approvals.html        approve / reject swap requests
     Book Makeup     makeup.html                book a makeup class for a teacher
     Rooms           department.html#rooms
     Sections        department.html#sections
     Events          department.html#events

   GET /api/coordinator/dashboard (coordinator only, own department only)
   gives the small numbers shown on the buttons. They are only a convenience:
   if the request fails the buttons still work, and the backend checks the
   role again on every page's own requests (403).
   Text from the server goes in with textContent only, never innerHTML.
   ========================================================================== */
(async function () {
  "use strict";

  const me = await TT.init({ allowed: ["coordinator"] });
  if (!me) return;

  const $ = (id) => document.getElementById(id);
  const stat = (name) => document.querySelector('[data-stat="' + name + '"]');
  const plural = (n, one, many) => n + " " + (n === 1 ? one : (many || one + "s"));

  function setStat(name, text, needsAttention) {
    const node = stat(name);
    if (!node) return;
    node.textContent = text;
    node.classList.toggle("attention", Boolean(needsAttention));
  }

  function clearStats() {
    document.querySelectorAll("[data-stat]").forEach((n) => { n.textContent = ""; });
  }

  let data;
  try {
    data = await window.TTApi.request("GET", "/api/coordinator/dashboard");
  } catch (err) {
    clearStats();
    // Demo mode (no backend) or a failed request: the buttons still open their pages.
    if (window.TTApi.isMock) {
      TT.showMsg($("coMsg"), "Demo mode: the numbers on the buttons need the real backend.", "");
    } else {
      TT.showError($("coMsg"), err);
    }
    return;
  }

  $("coTitle").textContent = "Coordinator Dashboard: " + data.department.name + " (" + data.department.code + ")";
  document.title = "Coordinator Dashboard: " + data.department.code + " | NUML Timetable Automation";

  // Upload
  setStat("upload", data.timetable.classes
    ? plural(data.timetable.classes, "class", "classes") + " in the timetable"
    : "No timetable uploaded yet", data.timetable.classes === 0);

  // Manage Staff
  const staff = data.staff;
  setStat("staff",
    plural(staff.total, "staff member") +
    (staff.unlinked ? " · " + staff.unlinked + " not linked to a teacher record" : "") +
    " · HOD: " + (staff.hod || "none yet"),
    staff.unlinked > 0 || !staff.hod);

  // Swap Approvals
  setStat("swaps", data.swaps.pending
    ? plural(data.swaps.pending, "request") + " waiting for you"
    : "Nothing waiting", data.swaps.pending > 0);

  // Book Makeup
  setStat("makeups", plural(data.makeups.scheduled, "makeup class", "makeup classes") + " scheduled");

  // Rooms
  setStat("rooms",
    plural(data.rooms.total, "room") +
    (data.rooms.without_capacity ? " · " + data.rooms.without_capacity + " without a capacity" : ""),
    data.rooms.without_capacity > 0);

  // Sections
  setStat("sections",
    plural(data.sections.total, "section") +
    (data.sections.without_student_count ? " · " + data.sections.without_student_count + " without a student count" : ""),
    data.sections.without_student_count > 0);

  // Events
  setStat("events", plural(data.events.upcoming, "upcoming event"));
})();
