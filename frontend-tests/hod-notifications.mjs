// HOD notifications (web_hod.docx R41-R48; answers of 18 Dec Q12): the HOD is
// told when a makeup class or a swap has really happened, and nothing before.
// Right after a login every staff member sees their unread notifications once
// in a view-only popup; the bell lists them with "Mark as read" only.
// Needs the demo seed against a fresh database: SE teacher tr-100201 "Dr. Ahmed
// Raza", HOD hod-100301 "Ms. Sara Khan", coordinator crd-100302 "Mr. Kamran
// Shah", student se-9244330, and the admin test.admin@gmail.com.
import { open, check, done, sleep, login, submit, API, PASSWORD } from "./lib.mjs";

const $ = (d, id) => d.getElementById(id);
async function until(fn, ms = 6000) {
  for (let t = 0; t < ms; t += 100) {
    if (fn()) return true;
    await sleep(100);
  }
  return fn();
}
async function api(method, path, who, body) {
  const r = await fetch(API + path, {
    method, headers: { Accept: "application/json", "Content-Type": "application/json", Authorization: "Bearer " + who.token },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  return { status: r.status, data: r.status === 204 ? null : await r.json() };
}
const unread = async (who) => (await api("GET", "/api/notifications/unread-count", who)).data.count;
const FLAG = "ttShowUnreadAfterLogin";

const raza = await login("tr-100201");
const sara = await login("hod-100301");
const kamran = await login("crd-100302");

/* Logs in on the real Timetable login page; returns that tab's sessionStorage flag. */
async function loginPage(identifier) {
  let flag = null;
  const { w, d } = await open("timetable/timetable-login.html", null, { wait: 800 });
  $(d, "identifier").value = identifier;
  $(d, "password").value = PASSWORD;
  submit(w, $(d, "ttLoginForm"));
  const token = () => w.localStorage.getItem("ttAuthToken") || w.localStorage.getItem("numlToken");
  await until(() => !!token() || /error/.test($(d, "ttLoginMsg").className), 15000);
  await sleep(300);
  flag = w.sessionStorage.getItem(FLAG);
  return { token: token(), archive: !w.localStorage.getItem("ttAuthToken") && !!w.localStorage.getItem("numlToken"), flag };
}

/* Opens a Timetable page in a tab whose login just set (or did not set) the flag. */
const tab = (page, who, flagged) => open(page, who, {
  side: "timetable", wait: 2500,
  setup(w) { if (flagged) w.sessionStorage.setItem(FLAG, "1"); }
});
const popup = (d) => $(d, "ttLoginNotice");

console.log("1. Nothing reaches the HOD while a makeup is only requested (R44)");
const before = await unread(sara);
let makeupId;
{
  const classes = (await api("GET", "/api/timetable?teacher_id=" + raza.me.teacher_id + "&limit=2000", raza)).data;
  const c = classes[0];
  const slots = (await api("POST", "/api/makeup/find-slots", raza, { section_id: c.section_id, teacher_id: raza.me.teacher_id, course_id: c.course_id })).data;
  check(Array.isArray(slots) && slots.length > 0, "the solver offers a slot");
  const s = slots[0];
  const r = await api("POST", "/api/makeup", raza, { course_id: c.course_id, section_id: c.section_id, teacher_id: raza.me.teacher_id,
    room_id: s.recommended_room.room_id, day_of_week: s.day_of_week, start_time: s.start_time, end_time: s.end_time });
  check(r.status === 201 && r.data.status === "requested", "Dr. Ahmed Raza asks for a makeup class: " + r.status);
  makeupId = r.data.id;
  check(await unread(sara) === before, "the HOD has nothing new");
}

console.log("2. The coordinator approves it: the HOD is told, by name (R42)");
{
  const r = await api("POST", `/api/makeup/${makeupId}/approve`, kamran);
  check(r.status === 200 && r.data.status === "scheduled", "approved: " + r.status);
  const mine = (await api("GET", "/api/notifications?unread_only=true", sara)).data;
  check(mine.length === before + 1 && /^Dr\. Ahmed Raza has a makeup class: /.test(mine[0].message), "the HOD's newest: " + (mine[0] && mine[0].message));
}

console.log("3. A staff login flags the popup; a student's and a reopened login page don't (Q12)");
{
  for (const who of ["tr-100201", "hod-100301", "crd-100302", "test.admin@gmail.com"]) {
    const { token, flag } = await loginPage(who);
    check(!!token && flag === "1", who + " logs in and the popup is due");
  }
  const st = await loginPage("se-9244330");
  check(st.archive && st.flag === null, "a student (handed to the Archive): no popup due");
  // already signed in: the login page only forwards, it is not a new login
  const { w } = await open("timetable/timetable-login.html", sara, { side: "timetable", wait: 1500 });
  check(w.sessionStorage.getItem(FLAG) === null, "an already-signed-in visit to the login page: no popup due");
}

console.log("4. The HOD's popup lists the unread notifications, view-only (R47, R48)");
let saraUnread;
{
  saraUnread = await unread(sara);
  const { w, d, errors } = await tab("timetable/timetable.html", sara, true);
  await until(() => !!popup(d));
  const p = popup(d);
  check(!!p, "the popup is shown after the login");
  if (p) {
    const items = [...p.querySelectorAll(".tt-login-notes li")];
    check(items.length === Math.min(saraUnread, 20), `it lists the unread ones: ${items.length} of ${saraUnread}`);
    check(/^Dr\. Ahmed Raza has a makeup class: /.test(items[0].textContent), "newest first, the makeup class");
    check(new RegExp(`^You have ${saraUnread} unread notifications?$`).test(p.querySelector("h2").textContent), "title: " + p.querySelector("h2").textContent);
    const buttons = [...p.querySelectorAll("button")].map((b) => b.textContent);
    check(buttons.length === 1 && buttons[0] === "Close", "only a Close button: " + buttons.join(", "));
    check(p.querySelector('[role="dialog"]').getAttribute("aria-modal") === "true", "a modal dialog");
    buttons.length && p.querySelector("button").click();
  }
  check(!popup(d), "Close shuts it");
  check(w.sessionStorage.getItem(FLAG) === null, "the flag is used up");
  check(await unread(sara) === saraUnread, "nothing was marked read by it");
  check(errors.length === 0, "no page errors " + errors.join("; "));
}

console.log("5. A reload or another page of the same session: no popup");
{
  const { d } = await tab("timetable/makeup.html", sara, false);
  await sleep(500);
  check(!popup(d), "not shown again");
}

console.log("6. Escape closes it too; a teacher sees theirs");
{
  const { w, d } = await tab("timetable/swaps.html", raza, true);
  await until(() => !!popup(d));
  check(!!popup(d) && /makeup class added/i.test(popup(d).textContent), "the teacher's popup: their makeup class");
  d.dispatchEvent(new w.KeyboardEvent("keydown", { key: "Escape" }));
  check(!popup(d), "Escape shuts it");
}

console.log("6b. The coordinator's and the admin's start pages show it too (Q12; unread list stubbed: the seed gives them none)");
{
  const admin = await login("test.admin@gmail.com");
  for (const [who, page] of [[kamran, "timetable/department.html"], [admin, "timetable/admin.html"]]) {
    const { d } = await open(page, who, { side: "timetable", wait: 2500, setup(w) {
      w.sessionStorage.setItem(FLAG, "1");
      const real = w.fetch;
      w.fetch = (u, o) => /\/api\/notifications\?.*unread_only=true/.test(String(u))
        ? Promise.resolve(new Response(JSON.stringify([{ id: 9, type: "general", message: "Stubbed note", is_read: false, created_at: "2026-12-18T09:00:00Z" }]), { status: 200, headers: { "Content-Type": "application/json" } }))
        : real(u, o);
    } });
    await until(() => !!popup(d));
    check(!!popup(d) && /Stubbed note/.test(popup(d).textContent), who.me.role + " on " + page + ": the popup is shown");
  }
}

console.log("7. Nothing unread: no popup");
{
  await api("POST", "/api/notifications/read-all", sara);
  const { d } = await tab("timetable/timetable.html", sara, true);
  await sleep(1000);
  check(!popup(d), "no empty popup for the HOD");
}

console.log("8. The bell shows the HOD's notifications with Mark as read only (R46, R48)");
{
  // one new unread for the HOD: the coordinator books a makeup class for Dr. Ahmed Raza directly
  const classes = (await api("GET", "/api/timetable?teacher_id=" + raza.me.teacher_id + "&limit=2000", raza)).data;
  const c = classes[classes.length - 1];
  const s = (await api("POST", "/api/makeup/find-slots", kamran, { section_id: c.section_id, teacher_id: raza.me.teacher_id, course_id: c.course_id })).data[0];
  const r = await api("POST", "/api/makeup", kamran, { course_id: c.course_id, section_id: c.section_id, teacher_id: raza.me.teacher_id,
    room_id: s.recommended_room.room_id, day_of_week: s.day_of_week, start_time: s.start_time, end_time: s.end_time });
  check(r.status === 201 && r.data.status === "scheduled", "the coordinator books one directly: " + r.status);

  const { d } = await tab("timetable/timetable.html", sara, false);
  const bell = d.querySelector(".tt-bell");
  await until(() => !d.querySelector(".tt-badge").hidden);
  check(d.querySelector(".tt-badge").textContent === "1", "the badge counts it: " + d.querySelector(".tt-badge").textContent);
  bell.click();
  await until(() => d.querySelectorAll(".tt-note").length > 0);
  const note = d.querySelector(".tt-note.unread");
  check(!!note && /^Dr\. Ahmed Raza has a makeup class: /.test(note.querySelector("p").textContent), "listed in the bell: " + (note && note.querySelector("p").textContent));
  const actions = note ? [...note.querySelectorAll("button")].map((b) => b.textContent) : [];
  check(actions.length === 1 && actions[0] === "Mark as read", "its only action is Mark as read: " + actions.join(", "));
}

done();
