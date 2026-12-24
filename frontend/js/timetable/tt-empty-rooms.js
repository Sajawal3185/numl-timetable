/* ==========================================================================
   tt-empty-rooms.js  -  empty-rooms.html (all staff).

   GET /api/rooms/empty?day=&start=&end=&min_capacity=&department_id=
     rooms with no class overlapping [start, end) that weekday: nothing in the
     timetable and no scheduled makeup class. department_id keeps that
     department's rooms and the shared ones (the rooms its classes may use).
   It opens on "today, the next full hour" and searches straight away. Rooms of
   unknown size come last: the makeup finder never offers them until someone
   sets their capacity (My Department -> Rooms).
   ========================================================================== */
(async function () {
  "use strict";

  const me = await TT.init({ allowed: ["teacher", "coordinator"] });   // not the HOD (Q7), not the admin (books no makeups)
  if (!me) return;

  const el = TT.el;
  const $ = (id) => document.getElementById(id);
  const two = (n) => String(n).padStart(2, "0");
  // Working hours (tt-config.js): "08:00" -> 8, for the defaults; the strings compare as they are.
  const OPEN = TT_CONFIG.WORKING_HOURS.start;
  const CLOSE = TT_CONFIG.WORKING_HOURS.end;
  const openHour = parseInt(OPEN, 10);
  const closeHour = parseInt(CLOSE, 10);

  let deptById = new Map();

  /* Today (Monday on a Saturday or Sunday: no classes then), from the next full
     hour to the hour after, always inside the working hours. */
  function setDefaults() {
    const now = new Date();
    const today = TT.DAYS[(now.getDay() + 6) % 7];   // getDay(): 0 = Sunday
    const day = TT.DAYS.slice(0, 5).includes(today) ? today : "Monday";
    const hour = Math.min(Math.max(now.getHours() + 1, openHour), closeHour - 1);
    $("erDay").value = day;
    $("erStart").value = two(hour) + ":00";
    $("erEnd").value = two(hour + 1) + ":00";
  }

  $("erHours").textContent = "Working hours: " + OPEN + " to " + CLOSE + ".";

  if (me.department_id == null) {
    $("erScope").value = "all";
    $("erScope").disabled = true;   // no department: every room
  }

  async function find(event) {
    if (event) event.preventDefault();
    const start = $("erStart").value;
    const end = $("erEnd").value;
    const seats = $("erSeats").value.trim();
    if (!start || !end) { TT.showMsg($("erMsg"), "Choose the start and end time.", "error"); return; }
    if (start < OPEN || end > CLOSE || start >= CLOSE) {
      TT.showMsg($("erMsg"), "Choose a time between " + OPEN + " and " + CLOSE + ", the hours the university works.", "error");
      return;
    }
    if (end <= start) { TT.showMsg($("erMsg"), "The end time must be after the start time.", "error"); return; }
    if (seats && !/^\d+$/.test(seats)) { TT.showMsg($("erMsg"), "Seats is a whole number.", "error"); return; }
    if (seats && Number(seats) > TT_CONFIG.MAX_SEATS) {
      TT.showMsg($("erMsg"), "No room has more than " + TT_CONFIG.MAX_SEATS + " seats.", "error");
      return;
    }

    const query = { day: $("erDay").value, start, end };
    if (seats) query.min_capacity = seats;
    if ($("erScope").value === "mine" && me.department_id != null) query.department_id = me.department_id;

    $("erFind").disabled = true;
    TT.showMsg($("erMsg"), "Looking…");
    let rooms;
    try {
      rooms = await window.TTApi.request("GET", "/api/rooms/empty", { query });
    } catch (err) {
      // the last result would read as the answer to this search: clear it
      TT.clear($("erTable"));
      $("erWrap").hidden = true;
      $("erEmpty").hidden = true;
      TT.showError($("erMsg"), err);
      return;
    } finally {
      $("erFind").disabled = false;
    }
    render(rooms);
    TT.showMsg($("erMsg"), (rooms.length === 1 ? "1 room is free" : rooms.length + " rooms are free") +
      " on " + query.day + ", " + start + " to " + end + ".", rooms.length ? "ok" : "");
  }

  function render(rooms) {
    const table = $("erTable");
    TT.clear(table);
    $("erWrap").hidden = rooms.length === 0;
    $("erEmpty").hidden = rooms.length > 0;
    if (!rooms.length) return;
    const head = el("thead", {}, [el("tr", {}, ["Room", "Seats", "Type", "Building", "Belongs to"]
      .map((h) => el("th", { text: h, attrs: { scope: "col" } })))]);
    const body = el("tbody", {}, rooms.map((r) => {
      // no department: shared. A department whose name didn't load: "—", never "Shared"
      const belongs = r.department_id == null ? "Shared" : (deptById.get(r.department_id) || { code: "—" }).code;
      return el("tr", {}, [
        el("td", {}, [el("strong", { text: r.name })]),
        el("td", { text: r.capacity == null ? "Unknown" : r.capacity }),
        el("td", { text: r.room_type === "lab" ? "Lab" : "Lecture room" }),
        el("td", { text: r.building || "—" }),
        el("td", { text: belongs })
      ]);
    }));
    table.append(head, body);
  }

  try {
    const departments = await window.TTApi.request("GET", "/api/departments");
    deptById = new Map(departments.map((d) => [d.id, d]));
  } catch (err) {
    // names only: the search still works, a department's room just says "—"
  }

  $("erForm").addEventListener("submit", find);
  setDefaults();
  find();
})();
