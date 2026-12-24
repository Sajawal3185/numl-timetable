// Empty Rooms (html/timetable/empty-rooms.html): the default search, a room busy
// in the timetable, a room taken by a booked makeup class, seats, the
// department scope, and bad times. Needs the demo seed on a fresh database and
// the backend with #137 (rooms per department) and #146 (makeups take rooms).
import { open, check, done, submit, sleep, login, API } from "./lib.mjs";

const $ = (d, id) => d.getElementById(id);
const text = (d, id) => $(d, id).textContent;

async function until(fn, ms = 4000) {
  for (let t = 0; t < ms; t += 100) {
    if (fn()) return true;
    await sleep(100);
  }
  return fn();
}

const roomNames = (d) => [...$(d, "erTable").querySelectorAll("tbody tr strong")].map((s) => s.textContent);
async function api(method, path, token, body) {
  const r = await fetch(API + path, { method, body: body === undefined ? undefined : JSON.stringify(body),
    headers: { Accept: "application/json", "Content-Type": "application/json", Authorization: "Bearer " + token } });
  return { status: r.status, data: await r.json().catch(() => null) };
}

async function search(w, d, day, start, end, extra = {}) {
  $(d, "erDay").value = day;
  $(d, "erStart").value = start;
  $(d, "erEnd").value = end;
  $(d, "erSeats").value = extra.seats || "";
  if (extra.scope) $(d, "erScope").value = extra.scope;
  submit(w, $(d, "erForm"));
  await sleep(200);
  await until(() => !/Looking/.test(text(d, "erMsg")));
}

const admin = await login("adm-100001");
const teacher = await login("tr-100201");   // SE

console.log("1. A teacher's search");
const { w, d, errors } = await open("timetable/empty-rooms.html", teacher, { side: "timetable", wait: 2000 });
{
  await until(() => /free on/.test(text(d, "erMsg")));
  check(/rooms? (is|are) free on \w+day, \d\d:00 to \d\d:00\./.test(text(d, "erMsg")), "opens on today, the next hour: " + text(d, "erMsg"));
  check([...d.querySelectorAll("nav a")].some((a) => a.textContent === "Empty Rooms" && a.classList.contains("active")), "the nav has Empty Rooms");

  // the timetable: Monday 08:30-10:00 BSSE-5A's SE-311 is in R-101
  await search(w, d, "Monday", "08:30", "10:00");
  const monday = roomNames(d);
  check(monday.length > 0 && !monday.includes("R-101"), "R-101 is busy Monday 08:30: " + monday.join(", "));
  await search(w, d, "Monday", "08:00", "08:30");
  check(roomNames(d).includes("R-101"), "and free just before");

  await search(w, d, "Monday", "08:30", "10:00", { seats: "61" });
  check(/No room has more than 60 seats/.test(text(d, "erMsg")), "more than 60 seats is refused in the page: " + text(d, "erMsg"));

  await search(w, d, "Monday", "10:00", "09:00");
  check(/end time must be after/.test(text(d, "erMsg")), "end before start is refused in the page");

  // Night hours are not working hours (the screenshot of 00:00 to 22:00): refused in the page, nothing asked
  const shown = $(d, "erTable").innerHTML;
  const before = [];
  const asked = w.fetch;
  w.fetch = (url, opts) => { if (/\/api\/rooms\/empty/.test(String(url))) before.push(url); return asked(url, opts); };
  for (const [from, to] of [["00:00", "22:00"], ["07:00", "09:00"], ["18:00", "20:00"], ["19:10", "20:00"], ["22:00", "23:00"]]) {
    await search(w, d, "Monday", from, to);
    check(/between 08:00 and 19:10/.test(text(d, "erMsg")) && /error/.test($(d, "erMsg").className),
      from + " to " + to + " is refused: " + text(d, "erMsg"));
  }
  check(before.length === 0 && $(d, "erTable").innerHTML === shown, "a refused time asks nothing and leaves the table as it was");
  await search(w, d, "Monday", "08:00", "19:10");
  check(/free on Monday, 08:00 to 19:10/.test(text(d, "erMsg")), "the whole working day is allowed: " + text(d, "erMsg"));
  w.fetch = asked;
  check($(d, "erStart").min === "08:00" && $(d, "erEnd").max === "19:10" && /08:00 to 19:10/.test(text(d, "erHours")),
    "the time pickers and the note show the working hours");

  // a failed search doesn't leave the last table under its error (review of #149)
  await search(w, d, "Monday", "08:00", "08:30");
  const realFetch = w.fetch;
  w.fetch = (url, opts) => (/\/api\/rooms\/empty/.test(String(url)) ? Promise.reject(new TypeError("offline")) : realFetch(url, opts));
  await search(w, d, "Monday", "08:30", "10:00");
  w.fetch = realFetch;
  check($(d, "erWrap").hidden && roomNames(d).length === 0 && /error/.test($(d, "erMsg").className),
    "a failed search clears the table: " + text(d, "erMsg"));
}

console.log("2. A booked makeup class takes its room");
{
  const entry = (await api("GET", "/api/timetable?teacher_id=" + teacher.me.teacher_id, teacher.token)).data[0];
  const want = { section_id: entry.section_id, teacher_id: entry.teacher_id, course_id: entry.course_id, duration_minutes: 60, days: ["Wednesday"] };
  const slot = (await api("POST", "/api/makeup/find-slots", admin.token, want)).data[0];
  const booked = await api("POST", "/api/makeup", admin.token, { ...want, room_id: slot.recommended_room.room_id,
    day_of_week: slot.day_of_week, start_time: slot.start_time, end_time: slot.end_time });
  check(booked.status === 201, "booked " + slot.recommended_room.room_name + " " + slot.day_of_week + " " + slot.start_time);
  await search(w, d, slot.day_of_week, slot.start_time.slice(0, 5), slot.end_time.slice(0, 5), { scope: "all" });
  check(!roomNames(d).includes(slot.recommended_room.room_name), "it is not listed as free then: " + roomNames(d).join(", "));
}

console.log("3. My department's rooms, or all");
{
  const cs = (await api("GET", "/api/departments", admin.token)).data.find((x) => x.code === "CS");
  const made = await api("POST", "/api/rooms", admin.token, { name: "CS-LAB-7", capacity: 40, room_type: "lab", department_id: cs.id });
  check(made.status === 201, "a CS room exists");
  await search(w, d, "Friday", "18:00", "19:00", { scope: "mine" });
  check(!roomNames(d).includes("CS-LAB-7") && roomNames(d).length > 0, "SE's teacher: CS's room is not among theirs");
  await search(w, d, "Friday", "18:00", "19:00", { scope: "all" });
  const row = [...$(d, "erTable").querySelectorAll("tbody tr")].find((tr) => tr.textContent.startsWith("CS-LAB-7"));
  check(!!row && /Lab/.test(row.textContent) && /CS$/.test(row.textContent), "All rooms: CS-LAB-7, a lab of CS");
  check(errors.length === 0, "no page errors " + errors.join("; "));
}

console.log("4. Not the HOD's page (Q7, web_hod.docx)");
{
  const hod = await open("timetable/empty-rooms.html", "hod-100301", { side: "timetable", wait: 2000 });
  check(/not available for your role/.test(text(hod.d, "ttGate")) && $(hod.d, "ttMain").hidden, "a HOD gets the refusal card");
  check(![...hod.d.querySelectorAll(".tt-nav-links a")].some((a) => a.textContent === "Empty Rooms"), "and no Empty Rooms link");
  check(hod.errors.length === 0, "no page errors " + hod.errors.join("; "));
}

done();
