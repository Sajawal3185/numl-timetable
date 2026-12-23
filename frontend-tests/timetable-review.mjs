// Timetable drafts and the HOD's Timetable Review (web_hod.docx R8-R22, R49,
// R50; answers of 18 Dec Q2, Q3, Q5): the coordinator changes a draft on
// Department Timetable and sends it; the HOD reviews it on Timetable Review,
// rejects it with a note, the coordinator reads it and sends it again, the HOD
// approves and it is live. A draft older than live is refused; a class added by
// hand that now clashes with another department's is refused by name.
// Needs the demo seed against a fresh database: SE coordinator crd-100302 "Mr.
// Kamran Shah", HOD hod-100301 "Ms. Sara Khan", teacher tr-100201 "Dr. Ahmed
// Raza"; SE sections BSSE-5A and BSSE-5B; CS section BSCS-3A; admin adm-100001.
import { open, check, done, sleep, login, submit, choose, API } from "./lib.mjs";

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
const buttonIn = (node, label) => node && [...node.querySelectorAll("button")].find((b) => b.textContent === label);

const kamran = await login("crd-100302");
const sara = await login("hod-100301");
const raza = await login("tr-100201");
const admin = await login("adm-100001");
const depts = (await api("GET", "/api/departments", admin)).data;
const se = depts.find((x) => x.code === "SE");
const cs = depts.find((x) => x.code === "CS");
const live = async (dept) => (await api("GET", "/api/timetable?limit=2000&department_id=" + dept.id, admin)).data;
const seBefore = await live(se);

/* Adds a class in the coordinator's open draft through the page's form. */
async function addInPage(w, d, { section, course, teacher, room, day, start, end }) {
  $(d, "dtAdd").click();
  choose(d, "dtfSection", section);
  choose(d, "dtfCourse", course);
  if (teacher) choose(d, "dtfTeacher", teacher);
  if (room) choose(d, "dtfRoom", room);
  $(d, "dtfDay").value = day;
  $(d, "dtfStart").value = start;
  $(d, "dtfEnd").value = end;
  submit(w, $(d, "dtForm"));
  await until(() => /^Added to draft/.test(text(d, "dtMsg")) || /error/.test($(d, "dtFormMsg").className));
}

let draftId;
console.log("1. The coordinator starts a draft, changes it and sends it (R8, R9, R50)");
{
  const { w, d, errors } = await open("timetable/dept-timetable.html", kamran, { side: "timetable", wait: 2500 });
  await until(() => /a week/.test(text(d, "dtSummary")));
  check(!$(d, "dtDraft").hidden && text(d, "dtDraftTitle") === "Live timetable" && !$(d, "dtDraftStart").hidden, "live, with Start a draft");
  check($(d, "dtAdd").hidden && !d.querySelector("#dtWeek button"), "live can't be changed here");
  check(/approves/.test(text(d, "dtIntro")), "the page says changes wait for the HOD: " + text(d, "dtIntro"));

  $(d, "dtDraftStart").click();
  await until(() => /^Draft #\d+ started/.test(text(d, "dtDraftMsg")));
  draftId = Number(/#(\d+)/.exec(text(d, "dtDraftTitle"))[1]);
  check($(d, "dtDraftSubmit").disabled && /Nothing in this draft differs/.test($(d, "dtDraftSubmit").title), "Send stays closed with no change");
  await addInPage(w, d, { section: "BSSE-5A", course: "SE-312", teacher: "Mr. Bilal Ahmed", room: "R-201", day: "Friday", start: "14:00", end: "15:00" });
  check(/^Added to draft #\d+: SE-312 for BSSE-5A on Friday 14:00–15:00/.test(text(d, "dtMsg")), "added: " + text(d, "dtMsg"));
  // change: Dr. Ahmed Raza's Friday SE-311 for BSSE-5B moves to Thursday 14:00
  const friday = [...d.querySelectorAll("#dtWeek [aria-label=Friday] .tt-class")].find((c) => /SE-311/.test(c.textContent) && /BSSE-5B/.test(c.textContent));
  buttonIn(friday, "Change").click();
  $(d, "dtfDay").value = "Thursday";
  $(d, "dtfStart").value = "14:00"; $(d, "dtfEnd").value = "15:30";
  submit(w, $(d, "dtForm"));
  await until(() => /^Changed in draft/.test(text(d, "dtMsg")));
  check(/1 class added, 1 changed, 0 removed against live/.test(text(d, "dtDraftState")), "the draft counts its changes: " + text(d, "dtDraftState"));
  check(JSON.stringify(await live(se)) === JSON.stringify(seBefore), "live is unchanged (R21)");

  $(d, "dtDraftSubmit").click();
  await until(() => /^Sent to the HOD/.test(text(d, "dtDraftMsg")));
  check(/waiting for the HOD/.test(text(d, "dtDraftTitle")) && $(d, "dtAdd").hidden && !d.querySelector("#dtWeek button"), "pending: read-only");
  check(text(d, "dtDraftDiscard") === "Withdraw and discard", "it can still be withdrawn");
  const told = (await api("GET", "/api/notifications?unread_only=true", sara)).data;
  check(told.some((n) => n.message === `Mr. Kamran Shah sent the SE timetable for your approval (draft #${draftId}).`), "the HOD is told (R10)");
  check(errors.length === 0, "no page errors " + errors.join("; "));
}

console.log("2. Teachers and students see no draft (R22)");
{
  check((await api("GET", "/api/timetable-drafts", raza)).status === 403, "a teacher: 403");
  const student = await login("se-9244330");
  check((await api("GET", "/api/timetable-drafts/" + draftId, student)).status === 403, "a student: 403");
  const t = await open("timetable/timetable-review.html", raza, { side: "timetable", wait: 2000 });
  check(t.d.getElementById("ttMain").hidden && !navLabels(t.d).includes("Timetable Review"), "a teacher: no page, no nav link");
  const c = await open("timetable/timetable-review.html", kamran, { side: "timetable", wait: 2000 });
  check(c.d.getElementById("ttMain").hidden && !navLabels(c.d).includes("Timetable Review"), "the coordinator: no review page (R19)");
}

console.log("3. The HOD reviews it and rejects it with a note (R11, R15, R49)");
{
  const { w, d, errors } = await open("timetable/timetable-review.html", sara, { side: "timetable", wait: 2500 });
  check(navLabels(d).includes("Timetable Review"), "the HOD's nav has Timetable Review: " + navLabels(d).join(", "));
  await until(() => !$(d, "trReview").hidden);
  const cards = [...$(d, "trList").querySelectorAll(".paper-card")];
  check(cards.length === 1 && /SE timetable · draft #\d+/.test(cards[0].textContent) && /Sent by Mr\. Kamran Shah/.test(cards[0].textContent), "one draft waits: " + (cards[0] && cards[0].textContent));
  check(/1 class added, 1 changed, 0 removed/.test(text(d, "trChanges")), "what it changes: " + text(d, "trChanges"));
  check(d.querySelectorAll("#trWeek .tr-added").length === 1 && d.querySelectorAll("#trWeek .tr-changed").length === 1, "the added and changed classes are marked");
  $(d, "trOnlyChanged").checked = true;
  $(d, "trOnlyChanged").dispatchEvent(new w.Event("change"));
  check(d.querySelectorAll("#trWeek .tt-class").length === 2 && /2 classes that changed/.test(text(d, "trSummary")), "only what changed: " + text(d, "trSummary"));

  $(d, "trReject").click();
  check(/Write a note/.test(text(d, "trDecideMsg")), "no note: refused in the page");
  $(d, "trNote").value = "Friday 14:00 is the department meeting";
  $(d, "trReject").click();
  await until(() => /^Rejected/.test(text(d, "trMsg")));
  check(/^Rejected\. Draft #\d+ went back to the coordinator with your note\./.test(text(d, "trMsg")) && $(d, "trReview").hidden && !$(d, "trEmpty").hidden,
    "rejected; nothing waits now: " + text(d, "trMsg"));
  check(JSON.stringify(await live(se)) === JSON.stringify(seBefore), "live is unchanged");
  check(errors.length === 0, "no page errors " + errors.join("; "));
}

console.log("4. The coordinator reads the note, changes the draft and sends it again (R16, R17)");
{
  const { w, d, errors } = await open("timetable/dept-timetable.html", kamran, { side: "timetable", wait: 2500 });
  await until(() => !$(d, "dtDraftNote").hidden);
  check(text(d, "dtDraftNote") === "Rejected by Ms. Sara Khan: Friday 14:00 is the department meeting Change the draft and send it again.", "the note: " + text(d, "dtDraftNote"));
  check(/: rejected$/.test(text(d, "dtDraftTitle")) && !$(d, "dtAdd").hidden, "rejected: editable again");
  const added = [...d.querySelectorAll("#dtWeek [aria-label=Friday] .tt-class")].find((c) => /SE-312/.test(c.textContent) && /14:00/.test(c.textContent));
  buttonIn(added, "Change").click();
  $(d, "dtfStart").value = "15:00"; $(d, "dtfEnd").value = "16:00";
  submit(w, $(d, "dtForm"));
  await until(() => /^Changed in draft/.test(text(d, "dtMsg")));
  $(d, "dtDraftSubmit").click();
  await until(() => /^Sent to the HOD/.test(text(d, "dtDraftMsg")));
  check(/waiting for the HOD/.test(text(d, "dtDraftTitle")), "pending again");
  const notes = (await api("GET", "/api/notifications", kamran)).data;
  check(notes.some((n) => /^Ms\. Sara Khan rejected your SE timetable \(draft #\d+\): Friday 14:00 is the department meeting$/.test(n.message)), "the coordinator was told why");
  check(errors.length === 0, "no page errors " + errors.join("; "));
}

console.log("5. The HOD approves: it is live, and the teacher's week shows it (R12, R13, R20)");
{
  const { w, d, errors } = await open("timetable/timetable-review.html", sara, { side: "timetable", wait: 2500 });
  await until(() => !$(d, "trReview").hidden);
  let asked = "";
  w.confirm = (m) => { asked = m; return false; };
  $(d, "trApprove").click();
  await sleep(300);
  check(/^Approve draft #\d+\? It becomes the live SE timetable at once/.test(asked) && JSON.stringify(await live(se)) === JSON.stringify(seBefore), "asks first; No changes nothing");
  w.confirm = () => true;
  $(d, "trApprove").click();
  await until(() => /^Approved/.test(text(d, "trMsg")), 10000);
  check(/^Approved\. Draft #\d+ is now the live SE timetable/.test(text(d, "trMsg")), "approved: " + text(d, "trMsg"));
  const now = await live(se);
  check(now.length === seBefore.length + 1 && now.some((e) => e.day_of_week === "Friday" && e.start_time === "15:00:00"), "live has the added class");
  const razaWeek = (await api("GET", "/api/timetable?teacher_id=" + raza.me.teacher_id, raza)).data;
  check(razaWeek.some((e) => e.day_of_week === "Thursday" && e.start_time === "14:00:00") &&
    !razaWeek.some((e) => e.day_of_week === "Friday" && e.start_time === "08:30:00"), "Dr. Ahmed Raza's week has the moved class (R13)");
  check((await api("POST", "/api/timetable-drafts/" + draftId + "/approve", sara)).status === 409, "a second approval: 409 (R20)");
  check(errors.length === 0, "no page errors " + errors.join("; "));
}

console.log("6. A draft older than live is refused; the coordinator discards it (Q3)");
{
  const start = await api("POST", "/api/timetable-drafts", kamran, { department_id: se.id });
  const copy = start.data.entries[0];
  await api("PUT", `/api/timetable-drafts/${start.data.id}/entries/${copy.id}`, kamran, { group_label: "G1" });
  await api("POST", `/api/timetable-drafts/${start.data.id}/submit`, kamran);
  // meanwhile an admin fixes a live class
  const any = (await live(se))[1];
  check((await api("PUT", "/api/timetable/" + any.id, admin, { group_label: "G2" })).status === 200, "an admin changes live directly (Q5)");

  const { d, errors } = await open("timetable/timetable-review.html", sara, { side: "timetable", wait: 2500 });
  await until(() => !$(d, "trReview").hidden);
  $(d, "trApprove").click();
  await until(() => /error/.test($(d, "trDecideMsg").className));
  check(/^The live SE timetable changed after this draft was started/.test(text(d, "trDecideMsg")), "the HOD is told why: " + text(d, "trDecideMsg"));

  const c = await open("timetable/dept-timetable.html", kamran, { side: "timetable", wait: 2500 });
  await until(() => !c.d.getElementById("dtDraftDiscard").hidden);
  c.d.getElementById("dtDraftDiscard").click();
  await until(() => /discarded/.test(c.d.getElementById("dtDraftMsg").textContent));
  check(c.d.getElementById("dtDraftTitle").textContent === "Live timetable" && !c.d.getElementById("dtDraftStart").hidden, "back to live, a new draft can start");
  check(errors.length === 0 && c.errors.length === 0, "no page errors " + errors.concat(c.errors).join("; "));
}

console.log("7. A class added by hand that now clashes with another department's is refused by name");
{
  const start = await api("POST", "/api/timetable-drafts", kamran, { department_id: se.id });
  const sections = (await api("GET", "/api/sections?department_id=" + se.id, admin)).data;
  const courses = (await api("GET", "/api/courses?limit=500", admin)).data;
  const rooms = (await api("GET", "/api/rooms?limit=500", admin)).data;
  const r102 = rooms.find((r) => r.name === "R-102").id;
  const add = await api("POST", `/api/timetable-drafts/${start.data.id}/entries`, kamran, { section_id: sections.find((s) => s.name === "BSSE-5B").id,
    course_id: courses.find((x) => x.code === "SE-313").id, room_id: r102, day_of_week: "Friday", start_time: "16:00", end_time: "17:00" });
  check(add.status === 201, "added to the draft: " + add.status);
  await api("POST", `/api/timetable-drafts/${start.data.id}/submit`, kamran);
  const csSection = (await api("GET", "/api/sections?department_id=" + cs.id, admin)).data[0];
  const csAdd = await api("POST", "/api/timetable", admin, { section_id: csSection.id, course_id: courses.find((x) => x.code === "CS-201").id,
    room_id: r102, day_of_week: "Friday", start_time: "16:00", end_time: "17:00" });
  check(csAdd.status === 201, "meanwhile CS takes R-102 at that time: " + csAdd.status);

  const { d } = await open("timetable/timetable-review.html", sara, { side: "timetable", wait: 2500 });
  await until(() => !$(d, "trReview").hidden);
  $(d, "trApprove").click();
  await until(() => $(d, "trDecideMsg").querySelectorAll("li").length > 0);
  const items = [...$(d, "trDecideMsg").querySelectorAll("li")].map((li) => li.textContent);
  check(/clashes with classes outside it/.test(text(d, "trDecideMsg")) && items.join() === "R-102 is already used by CS-201 for BSCS-3A on Friday 16:00-17:00.",
    "the clash, by name: " + text(d, "trDecideMsg") + " | " + items.join(" | "));
}

console.log("8. An admin reviews any department's draft (Q5); mock mode");
{
  const { d } = await open("timetable/timetable-review.html", admin, { side: "timetable", wait: 2500 });
  await until(() => $(d, "trList").querySelectorAll(".paper-card").length > 0);
  check(navLabels(d).includes("Timetable Review") && /SE timetable/.test(text(d, "trList")), "the admin sees SE's draft");
  const m = await open("timetable/timetable-review.html", null, { mock: true, wait: 1500,
    setup: (w) => { w.sessionStorage.setItem("ttMockSessions", JSON.stringify({ "mock-hod": 3 })); w.localStorage.setItem("ttAuthToken", "mock-hod"); } });
  check(!m.d.getElementById("trNotice").hidden && /Demo mode/.test(m.d.getElementById("trNotice").textContent), "mock mode: a notice");
}

done();
