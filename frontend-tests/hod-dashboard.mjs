// The HOD's one dashboard (web_hod.docx R29-R32, image 6; answers of 18 Dec Q6,
// Q7, Q10, Q13): a teacher promoted to HOD keeps their own week and gets the
// HOD's pages in one nav, lands on My Timetable with the four counts of image 6,
// and reads any department's week on Department Timetable without changing it.
// The teacher's nav does not change.
// Needs the demo seed against a fresh database: HOD hod-100301 "Ms. Sara Khan"
// (teaches), teacher tr-100201, SE coordinator crd-100302; SE and CS departments.
import { open, check, done, sleep, login, choose, API } from "./lib.mjs";

const $ = (d, id) => d.getElementById(id);
const text = (d, id) => $(d, id).textContent;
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
const navLabels = (d) => [...d.querySelectorAll(".tt-nav-links a")].map((a) => a.textContent);
// "My Weekly Classes" -> "4": the number on each card, by its label
const cards = (d) => Object.fromEntries([...d.querySelectorAll("#ttStats .tt-stat")]
  .map((c) => [c.querySelector(".tt-stat-label").textContent, c.querySelector(".tt-stat-value").textContent]));

const sara = await login("hod-100301");
const raza = await login("tr-100201");
const kamran = await login("crd-100302");
const admin = await login("adm-100001");
const depts = (await api("GET", "/api/departments", admin)).data;
const se = depts.find((x) => x.code === "SE");
const cs = depts.find((x) => x.code === "CS");

console.log("1. The HOD's nav: image 6's pages, plus Approvals (Q6); no Empty Rooms or Department (Q7)");
{
  const { d, w, errors } = await open("timetable/timetable.html", sara, { side: "timetable", wait: 2500 });
  const labels = navLabels(d);
  check(JSON.stringify(labels) === JSON.stringify(["My Timetable", "Swap Requests", "Approvals", "Makeup Classes",
    "Department Timetable", "Timetable Review", "Coordinator Management"]), "exactly these links, in this order: " + labels.join(", "));
  check(!!d.querySelector("#ttBellSlot"), "and the bell");
  // R30: the HOD lands on their timetable, not on Approvals
  check(w.TT_CONFIG.START_PAGE.hod === "timetable.html", "START_PAGE.hod is timetable.html: " + w.TT_CONFIG.START_PAGE.hod);
  check(d.querySelector(".tt-logo").getAttribute("href") === "timetable.html", "the logo leads there too");
  check(errors.length === 0, "no page errors " + errors.join("; "));
}

console.log("2. The teacher's nav and page are unchanged (R32)");
{
  const { d, errors } = await open("timetable/timetable.html", raza, { side: "timetable", wait: 2500 });
  const labels = navLabels(d);
  check(JSON.stringify(labels) === JSON.stringify(["My Timetable", "My Profile", "Swap Requests", "Class Change Requests", "Makeup Classes", "Empty Rooms"]),   // #44 and #30 added My Profile and Class Change Requests
    "the teacher's links: " + labels.join(", "));
  await until(() => /weekly class/.test(text(d, "ttSummary")));
  check(d.querySelector("h1").textContent === "My Timetable", "the heading is My Timetable");
  check((!$(d, "ttStats") || $(d, "ttStats").hidden) && d.querySelectorAll("#ttStats .tt-stat").length === 0, "no counts on a teacher's page");
  check(errors.length === 0, "no page errors " + errors.join("; "));
}

console.log("3. The HOD's dashboard: their week and the four counts of image 6 (R31)");
const saraWeek = (await api("GET", "/api/timetable?limit=2000&teacher_id=" + sara.me.teacher_id, sara)).data;
const seTeachers = (await api("GET", "/api/teachers?department_id=" + se.id, sara)).data;
const unread = (await api("GET", "/api/notifications/unread-count", sara)).data.count;
{
  check(saraWeek.length > 0 && seTeachers.length > 0, `the seed gives Sara ${saraWeek.length} classes and SE ${seTeachers.length} teachers`);
  const { d, errors } = await open("timetable/timetable.html", sara, { side: "timetable", wait: 2500 });
  await until(() => Object.keys(cards(d)).length === 4 && !Object.values(cards(d)).includes("…"));
  check(d.querySelector("h1").textContent === "HOD Dashboard", "the heading is HOD Dashboard: " + d.querySelector("h1").textContent);
  const c = cards(d);
  check(JSON.stringify(Object.keys(c)) === JSON.stringify(["My Weekly Classes", "Department Teachers", "Pending Timetables", "New Notifications"]),
    "four cards, as image 6: " + Object.keys(c).join(", "));
  check(c["My Weekly Classes"] === String(saraWeek.length), `My Weekly Classes is ${saraWeek.length}: ${c["My Weekly Classes"]}`);
  check(c["Department Teachers"] === String(seTeachers.length), `Department Teachers is ${seTeachers.length}: ${c["Department Teachers"]}`);
  check(c["Pending Timetables"] === "0", "Pending Timetables is 0 before any draft is sent: " + c["Pending Timetables"]);
  check(c["New Notifications"] === String(unread), `New Notifications is ${unread}: ${c["New Notifications"]}`);
  const pendingLink = [...d.querySelectorAll("#ttStats a.tt-stat")].find((a) => /Pending Timetables/.test(a.textContent));
  check(pendingLink && pendingLink.getAttribute("href") === "timetable-review.html", "Pending Timetables opens Timetable Review");
  check(d.querySelectorAll("#ttWeek .tt-class:not(.makeup)").length === saraWeek.length, "her week shows her " + saraWeek.length + " classes");
  check(errors.length === 0, "no page errors " + errors.join("; "));
}

console.log("4. A timetable sent by the coordinator shows as pending, and as a notification");
{
  const draft = (await api("POST", "/api/timetable-drafts", kamran, { department_id: se.id })).data;
  const sent = await api("POST", "/api/timetable-drafts/" + draft.id + "/submit", kamran);
  check(sent.status === 200, "the coordinator sends a draft: " + sent.status);
  const { d } = await open("timetable/timetable.html", sara, { side: "timetable", wait: 2500 });
  await until(() => cards(d)["Pending Timetables"] === "1");
  check(cards(d)["Pending Timetables"] === "1", "Pending Timetables is 1: " + cards(d)["Pending Timetables"]);
  check(cards(d)["New Notifications"] === String(unread + 1), "New Notifications is one more: " + cards(d)["New Notifications"]);
  // the HOD's decision, so the next scripts see no open draft
  await api("POST", "/api/timetable-drafts/" + draft.id + "/reject", sara, { note: "test" });
  await api("POST", "/api/timetable-drafts/" + draft.id + "/discard", kamran);
}

console.log("5. Department Timetable: the HOD picks a department and reads it; nothing to change (R6, R7, Q10)");
const csLive = (await api("GET", "/api/timetable?limit=2000&department_id=" + cs.id, sara)).data;
{
  const { d, errors } = await open("timetable/dept-timetable.html", sara, { side: "timetable", wait: 3000 });
  await until(() => /a week/.test(text(d, "dtSummary")));
  check(!$(d, "dtDeptLabel").hidden && $(d, "dtDept").value === String(se.id), "a department picker, on the HOD's own (SE)");
  check($(d, "dtDept").options.length === depts.length, "every department is in it: " + $(d, "dtDept").options.length);
  check(text(d, "dtTitle") === "Software Engineering Timetable", "own department's title: " + text(d, "dtTitle"));
  check($(d, "dtAdd").hidden && !d.querySelector("#dtWeek button"), "own department: no Add, Change or Remove");
  choose(d, "dtDept", "CS");
  await until(() => /Computer Science/.test(text(d, "dtTitle")) && /a week/.test(text(d, "dtSummary")));
  check(/Computer Science/.test(text(d, "dtTitle")), "the title follows the pick: " + text(d, "dtTitle"));
  check(d.querySelectorAll("#dtWeek .tt-class").length === csLive.length, `CS's ${csLive.length} classes are shown: ` + d.querySelectorAll("#dtWeek .tt-class").length);
  check($(d, "dtAdd").hidden && !d.querySelector("#dtWeek button"), "CS: no Add, Change or Remove");
  check(!$(d, "dtNotice").hidden && /read-only/.test(text(d, "dtNotice")) && /Computer Science/.test(text(d, "dtNotice")),
    "the notice says CS is read-only: " + text(d, "dtNotice"));
  check(errors.length === 0, "no page errors " + errors.join("; "));
  // the page hides the buttons; the backend is what refuses (HodReadOnlyTest)
  const put = await api("PUT", "/api/timetable/" + csLive[0].id, sara, { day_of_week: "Friday" });
  check(put.status === 403, "a HOD's change to a CS class is refused: " + put.status);
}
{
  const { d } = await open("timetable/dept-timetable.html?department=" + cs.id, sara, { side: "timetable", wait: 3000 });
  await until(() => /a week/.test(text(d, "dtSummary")));
  check($(d, "dtDept").value === String(cs.id) && /Computer Science/.test(text(d, "dtTitle")), "?department= opens CS for the HOD");
}
{
  const { d } = await open("timetable/dept-timetable.html", kamran, { side: "timetable", wait: 3000 });
  await until(() => /a week/.test(text(d, "dtSummary")));
  check($(d, "dtDeptLabel").hidden, "the coordinator still has no picker (their own department only)");
}

console.log("6. Mock mode: the HOD's page works without the counts (Q13)");
{
  const { d, errors } = await open("timetable/timetable.html", null, { mock: true, wait: 2000,
    setup: (w) => { w.sessionStorage.setItem("ttMockSessions", JSON.stringify({ "mock-hod": 3 })); w.localStorage.setItem("ttAuthToken", "mock-hod"); } });
  check(navLabels(d).includes("Timetable Review"), "the HOD's nav: " + navLabels(d).join(", "));
  check(!$(d, "ttStats") || $(d, "ttStats").hidden, "no counts in demo mode");
  check(errors.length === 0, "no page errors " + errors.join("; "));
}

done();
