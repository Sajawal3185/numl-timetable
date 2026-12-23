// Replace on upload (department.html) and the Department Timetable page
// (html/timetable/dept-timetable.html): SE's coordinator replaces the seeded
// timetable with a new version, then sees it by program, semester, shift and
// section, adds, changes and removes a class, and the student's My Timetable in
// the Archive shows it. Since web_hod.docx R8 (Q2) the coordinator's upload and
// changes go to a draft that the HOD approves (here through the API; the page
// is timetable-review.mjs's); only then are they live. Needs the demo seed (SE: BSSE-5A with 7 classes and
// BSSE-5B with 5; CS: BSCS-3A with 2) on a fresh database, and the backend's
// TimetableEntryController and replace=true.
import { open, check, done, submit, sleep, login, choose, API } from "./lib.mjs";

const $ = (d, id) => d.getElementById(id);
const text = (d, id) => $(d, id).textContent;
const options = (d, id) => [...$(d, id).options].map((o) => o.textContent);

async function until(fn, ms = 5000) {
  for (let t = 0; t < ms; t += 100) {
    if (fn()) return true;
    await sleep(100);
  }
  return fn();
}

async function api(method, path, token, body) {
  const r = await fetch(API + path, {
    method, headers: { Accept: "application/json", "Content-Type": "application/json", Authorization: "Bearer " + token },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  return { status: r.status, data: r.status === 204 ? null : await r.json() };
}

const admin = await login("adm-100001");
const depts = (await api("GET", "/api/departments", admin.token)).data;
const se = depts.find((x) => x.code === "SE");
const cs = depts.find((x) => x.code === "CS");
const sara = await login("hod-100301");
/* The HOD approves SE's open draft (the API; the Timetable Review page is timetable-review.mjs's). */
async function hodApproves() {
  const open = (await api("GET", "/api/timetable-drafts?status=pending", sara.token)).data;
  const r = await api("POST", "/api/timetable-drafts/" + open[0].id + "/approve", sara.token);
  check(r.status === 200, "the HOD approves draft #" + open[0].id + ": " + r.status);
}
const seClasses = async () => (await api("GET", "/api/timetable?limit=2000&department_id=" + se.id, admin.token)).data;
const csClasses = async () => (await api("GET", "/api/timetable?limit=2000&department_id=" + cs.id, admin.token)).data;

const NEW_VERSION = "Section,Day,Start,End,Course Code,Course Title,Teacher,Room\n" +
  "BSSE - B35 V-A-Mor,Monday,08:00,08:50,SE-311,Software Design and Architecture,Dr. Ahmed Raza,R-101\n" +
  "BSSE - B35 V-A-Mor,Tuesday,09:00,09:50,SE-312,Software Quality Engineering,Ms. Sara Khan,R-102\n" +
  "BSSE - B33 VII-A-Eve,Monday,17:00,17:50,SE-314,Database Systems,Mr. Bilal Ahmed,R-201\n" +
  // BSSE-5A (Ali Hassan's section) is in the new version too, with SE-315: a replace removes
  // the sections and courses the new file doesn't use, and section 4 needs both.
  "BSSE-5A,Friday,10:00,10:50,SE-315,Software Requirements Engineering,Ms. Sara Khan,R-102\n";

console.log("1. Replace: a new version of SE's timetable");
{
  check((await seClasses()).length === 12 && (await csClasses()).length === 2, "seeded: SE 12 classes, CS 2");
  const { w, d, errors } = await open("timetable/department.html", "crd-100302", { side: "timetable", wait: 2000 });
  [...d.querySelectorAll(".dp-tab")].find((t) => t.textContent === "Uploads").click();

  $(d, "dpKind").value = "sections";
  $(d, "dpKind").dispatchEvent(new w.Event("change"));
  check($(d, "dpReplaceLabel").hidden, "no Replace box for a list");
  $(d, "dpKind").value = "timetable";
  $(d, "dpKind").dispatchEvent(new w.Event("change"));
  check(!$(d, "dpReplaceLabel").hidden && !$(d, "dpReplace").checked, "Replace shows for a timetable, unticked");

  Object.defineProperty($(d, "dpFile"), "files", { value: [new File([NEW_VERSION], "se-v2.csv")], configurable: true });
  $(d, "dpFile").dispatchEvent(new w.Event("change"));
  $(d, "dpReplace").checked = true;
  $(d, "dpReplace").dispatchEvent(new w.Event("change"));
  submit(w, $(d, "dpUploadForm"));
  await until(() => !$(d, "dpSave").disabled);
  // R8: into the draft, which starts as a copy of live's 12
  check(/the draft keeps only this file's classes \(the 12 in it now are dropped from it\)/.test(text(d, "dpReport")), "the check says 12 go: " + text(d, "dpReport").slice(0, 160));
  check(/Sections not in this file are removed too \(1 section\): BSSE-5B\./.test(text(d, "dpReport")),
    "the check names the section that goes: " + text(d, "dpReport").slice(0, 400));
  check((await seClasses()).length === 12, "a check removes nothing");

  // ticking it off and on again needs a new check (the count belongs to the check)
  $(d, "dpReplace").checked = false;
  $(d, "dpReplace").dispatchEvent(new w.Event("change"));
  check($(d, "dpSave").disabled, "changing Replace closes Save until the next check");
  $(d, "dpReplace").checked = true;
  $(d, "dpReplace").dispatchEvent(new w.Event("change"));
  submit(w, $(d, "dpUploadForm"));
  await until(() => !$(d, "dpSave").disabled);

  let asked = "";
  w.confirm = (m) => { asked = m; return false; };
  $(d, "dpSave").click();
  await sleep(500);
  check(/^Replace the classes in SE's draft with the classes in se-v2\.csv\? The live timetable stays as it is until the HOD approves/.test(asked), "Save asks first: " + asked.slice(0, 120));
  check((await seClasses()).length === 12 && !$(d, "dpSave").disabled, "No keeps everything, Save stays open");

  w.confirm = () => true;
  $(d, "dpSave").click();
  await until(() => /^Saved/.test(text(d, "dpUploadMsg")), 10000);
  check(/to draft #\d+\. Nothing is live yet/.test(text(d, "dpUploadMsg")), "saved to the draft: " + text(d, "dpUploadMsg"));
  check(/Replaced in the draft: 12 classes dropped/.test(text(d, "dpReport")) && /4 classes added to draft #\d+/.test(text(d, "dpReport")),
    "the report: " + text(d, "dpReport").slice(0, 200));
  check((await seClasses()).length === 12, "live keeps its 12 until the HOD approves");
  const coordinator = await login("crd-100302");
  const draft = (await api("GET", "/api/timetable-drafts?status=open", coordinator.token)).data[0];
  check((await api("POST", "/api/timetable-drafts/" + draft.id + "/submit", coordinator.token)).status === 200, "the coordinator sends it");
  await hodApproves();
  const now = await seClasses();
  check(now.length === 4, "SE has the new version's 4 classes: " + now.length);
  const left = (await api("GET", "/api/sections?department_id=" + se.id, admin.token)).data.map((s) => s.name).sort();
  check(left.join() === "BSSE - B33 VII-A-Eve,BSSE - B35 V-A-Mor,BSSE-5A", "SE keeps only the new version's sections: " + left.join());
  check((await csClasses()).length === 2, "CS's classes are untouched");
  check(errors.length === 0, "no page errors " + errors.join("; "));
}

console.log("2. The Department Timetable: filters");
let sections;
{
  sections = (await api("GET", "/api/sections?department_id=" + se.id, admin.token)).data;
  const { w, d, errors } = await open("timetable/dept-timetable.html", "crd-100302", { side: "timetable", wait: 2500 });
  await until(() => /a week/.test(text(d, "dtSummary")));
  const nav = [...d.querySelectorAll(".tt-nav-links a")].map((a) => a.textContent);
  check(nav.includes("Department Timetable") && d.querySelector(".tt-nav-links a.active").textContent === "Department Timetable",
    "in the nav, marked as this page: " + nav.join(", "));
  check(text(d, "dtTitle") === "Software Engineering Timetable" && $(d, "dtDeptLabel").hidden, "own department, no picker: " + text(d, "dtTitle"));
  check(text(d, "dtSummary") === sections.length + " sections: 4 classes a week.", "the whole department: " + text(d, "dtSummary"));
  check(options(d, "dtProgram").join() === "All programs,BSSE", "programs: " + options(d, "dtProgram").join());
  check(options(d, "dtSemester").join() === "All semesters,Semester 5,Semester 7", "semesters from the names: " + options(d, "dtSemester").join());
  check(!$(d, "dtShiftLabel").hidden && options(d, "dtShift").join() === "Both shifts,Morning,Evening,Not stated", "shifts: " + options(d, "dtShift").join());

  choose(d, "dtSemester", "Semester 7");
  check(options(d, "dtSection").join() === "All 1 section above,BSSE - B33 VII-A-Eve", "semester 7 leaves one section: " + options(d, "dtSection").join());
  check(text(d, "dtSummary") === "BSSE - B33 VII-A-Eve: 1 class a week.", "and its week: " + text(d, "dtSummary"));
  check(options(d, "dtShift").join() === "Both shifts,Evening", "only the shifts left: " + options(d, "dtShift").join());

  $(d, "dtSemester").value = "";
  $(d, "dtSemester").dispatchEvent(new w.Event("change"));
  choose(d, "dtShift", "Morning");
  check(options(d, "dtSection").slice(1).join() === "BSSE - B35 V-A-Mor", "morning: " + options(d, "dtSection").join());
  choose(d, "dtSection", "B35");
  const cards = [...d.querySelectorAll("#dtWeek .tt-class")];
  check(cards.length === 2 && /SE-311/.test(cards[0].textContent) && /Dr\. Ahmed Raza/.test(cards[0].textContent) &&
    /R-101/.test(cards[0].textContent), "B35's two classes, with names: " + cards.map((c) => c.textContent.slice(0, 40)).join(" | "));
  check(!/BSSE - B35/.test(cards[0].textContent), "one section: its name isn't repeated on each card");
  check(errors.length === 0, "no page errors " + errors.join("; "));
}

console.log("3. Add, change and remove a class");
{
  const b35 = sections.find((s) => s.name === "BSSE - B35 V-A-Mor");
  const { w, d, errors } = await open("timetable/dept-timetable.html", "crd-100302", { side: "timetable", wait: 2500 });
  await until(() => /a week/.test(text(d, "dtSummary")));
  // R8: live first, read-only; changes go to a draft
  check($(d, "dtAdd").hidden && !d.querySelector("#dtWeek button"), "live: no Add, Change or Remove");
  $(d, "dtDraftStart").click();
  await until(() => /^Draft #\d+ started/.test(text(d, "dtDraftMsg")));
  check(!$(d, "dtAdd").hidden, "in the draft: Add a class: " + text(d, "dtDraftMsg"));
  choose(d, "dtSection", "B35");

  $(d, "dtAdd").click();
  check(!$(d, "dtForm").hidden && $(d, "dtfSection").value === String(b35.id), "the form opens on the section shown");
  check(options(d, "dtfTeacher")[0] === "No teacher" && options(d, "dtfRoom")[0] === "No room", "teacher and room may be left empty");
  choose(d, "dtfCourse", "SE-315");
  choose(d, "dtfTeacher", "Dr. Ahmed Raza");
  choose(d, "dtfRoom", "R-101");
  $(d, "dtfDay").value = "Monday";
  $(d, "dtfStart").value = "09:00"; $(d, "dtfEnd").value = "08:30";
  submit(w, $(d, "dtForm"));
  check(/end time must be after/.test(text(d, "dtFormMsg")), "end before start: refused in the page");

  $(d, "dtfStart").value = "08:30"; $(d, "dtfEnd").value = "09:20";
  submit(w, $(d, "dtForm"));
  await until(() => /SE-311/.test(text(d, "dtFormMsg")));
  check(/SE-311 for BSSE - B35 V-A-Mor on Monday 08:00-08:50/.test(text(d, "dtFormMsg")), "a clash names the class in the way: " + text(d, "dtFormMsg"));
  check(!$(d, "dtForm").hidden && (await seClasses()).length === 4, "nothing saved, the form stays open");

  $(d, "dtfStart").value = "09:00"; $(d, "dtfEnd").value = "09:50";
  submit(w, $(d, "dtForm"));
  await until(() => /^Added/.test(text(d, "dtMsg")));
  check(/^Added to draft #\d+: SE-315 for BSSE - B35 V-A-Mor on Monday 09:00–09:50\. Nobody is told/.test(text(d, "dtMsg")) && $(d, "dtForm").hidden, "added: " + text(d, "dtMsg"));
  const monday = [...d.querySelector("#dtWeek [aria-label=Monday]").querySelectorAll(".tt-class")].map((c) => c.textContent);
  check(monday.length === 2 && /SE-315/.test(monday[1]), "it shows on Monday");
  const ahmed = await login("tr-100201");
  const told = async () => (await api("GET", "/api/notifications", ahmed.token)).data;
  check(!(await told()).some((n) => /SE-315 for BSSE - B35/.test(n.message)) && (await seClasses()).length === 4, "not live, nobody told yet");

  // change: Tuesday's SE-312 moves to Wednesday in R-201
  const tuesday = d.querySelector("#dtWeek [aria-label=Tuesday] .tt-class");
  [...tuesday.querySelectorAll("button")].find((b) => b.textContent === "Change").click();
  check(/^Change SE-312 for BSSE - B35 V-A-Mor on Tuesday 09:00–09:50/.test(text(d, "dtFormTitle")) &&
    $(d, "dtfStart").value === "09:00" && options(d, "dtfTeacher")[$(d, "dtfTeacher").selectedIndex] === "Ms. Sara Khan",
    "the form holds the class: " + text(d, "dtFormTitle"));
  check(d.querySelector("#dtWeek .tt-class.editing") !== null, "the card being changed is marked");
  $(d, "dtfDay").value = "Wednesday";
  choose(d, "dtfRoom", "R-201");
  submit(w, $(d, "dtForm"));
  await until(() => /^Changed/.test(text(d, "dtMsg")));
  check(!d.querySelector("#dtWeek [aria-label=Tuesday] .tt-class") &&
    /SE-312/.test(d.querySelector("#dtWeek [aria-label=Wednesday] .tt-class").textContent), "it moved to Wednesday");
  check(!(await seClasses()).some((e) => e.day_of_week === "Wednesday"), "in the draft only");

  // remove it (No first)
  let asked = "";
  w.confirm = (m) => { asked = m; return false; };
  const wed = d.querySelector("#dtWeek [aria-label=Wednesday] .tt-class");
  [...wed.querySelectorAll("button")].find((b) => b.textContent === "Remove").click();
  await sleep(300);
  check(/^Remove SE-312 for BSSE - B35 V-A-Mor on Wednesday 09:00–09:50 from draft #\d+\?/.test(asked) &&
    d.querySelector("#dtWeek [aria-label=Wednesday] .tt-class") !== null, "asks first; No keeps it: " + asked);
  w.confirm = () => true;
  [...wed.querySelectorAll("button")].find((b) => b.textContent === "Remove").click();
  await until(() => /^Removed/.test(text(d, "dtMsg")));
  check(!d.querySelector("#dtWeek [aria-label=Wednesday] .tt-class") && (await seClasses()).length === 4, "removed from the draft; live as it was");

  // sent to the HOD; approved, it is live and the teacher is told
  $(d, "dtDraftSubmit").click();
  await until(() => /^Sent to the HOD/.test(text(d, "dtDraftMsg")));
  check(/waiting for the HOD/.test(text(d, "dtDraftTitle")) && $(d, "dtAdd").hidden && !d.querySelector("#dtWeek button"), "pending: nothing can be changed");
  await hodApproves();
  const live = await seClasses();
  check(live.length === 4 && live.some((e) => e.day_of_week === "Monday" && e.start_time === "09:00:00") &&
    !live.some((e) => e.day_of_week === "Tuesday" && e.start_time === "09:00:00"), "live: SE-315 added, SE-312 gone");
  check((await told()).some((n) => /The SE timetable was updated/.test(n.message)), "the teacher is told");
  check(errors.length === 0, "no page errors " + errors.join("; "));
}

console.log("4. A change shows in the student's My Timetable (the Archive)");
{
  const fiveA = sections.find((s) => s.name === "BSSE-5A");
  const { w, d } = await open("timetable/dept-timetable.html", "crd-100302", { side: "timetable", wait: 2500 });
  await until(() => /a week/.test(text(d, "dtSummary")));
  $(d, "dtDraftStart").click();
  await until(() => /^Draft #\d+ started/.test(text(d, "dtDraftMsg")));
  choose(d, "dtSection", "BSSE-5A");
  check(/^Draft #\d+ · BSSE-5A: 1 class a week\.$/.test(text(d, "dtSummary")), "BSSE-5A has only the new version's class: " + text(d, "dtSummary"));
  $(d, "dtAdd").click();
  check($(d, "dtfSection").value === String(fiveA.id), "the form opens on BSSE-5A");
  choose(d, "dtfCourse", "SE-314");
  $(d, "dtfDay").value = "Thursday";
  $(d, "dtfStart").value = "11:00"; $(d, "dtfEnd").value = "12:30";
  submit(w, $(d, "dtForm"));
  await until(() => /^Added/.test(text(d, "dtMsg")));
  check(/No teacher/.test(d.querySelector("#dtWeek .tt-class").textContent), "a class with no teacher yet: " + text(d, "dtMsg"));
  $(d, "dtDraftSubmit").click();
  await until(() => /^Sent to the HOD/.test(text(d, "dtDraftMsg")));
  await hodApproves();

  const archive = await open("my-timetable.html", "se-9244330", { wait: 2500 });
  const summary = archive.d.getElementById("ttSummary") ? archive.d.getElementById("ttSummary").textContent : archive.d.body.textContent;
  check(/2 weekly classes/.test(summary) && /SE-314/.test(archive.d.body.textContent), "Ali Hassan's week has it: " + summary.slice(0, 80));
}

console.log("5. Who can open it");
{
  const teacher = await open("timetable/dept-timetable.html", "tr-100201", { side: "timetable", wait: 2000 });
  check(/not available for your role/.test(teacher.d.getElementById("ttGate").textContent) && teacher.d.getElementById("ttMain").hidden,
    "a teacher gets the refusal card");
  check(![...teacher.d.querySelectorAll(".tt-nav-links a")].some((a) => a.textContent === "Department Timetable"), "and no nav link");

  const hod = await open("timetable/dept-timetable.html", "hod-100301", { side: "timetable", wait: 2500 });
  await until(() => /a week/.test(hod.d.getElementById("dtSummary").textContent));
  check(/classes a week/.test(hod.d.getElementById("dtSummary").textContent), "the HOD sees SE's week");
  // R2-R4 (web_hod.docx): the HOD views, never changes. No Add, no Change or Remove on a class,
  // and the API says no too (the page is only what is shown; the 403 is the real check).
  check(hod.d.getElementById("dtAdd").hidden, "the HOD has no Add a class");
  const hodButtons = [...hod.d.querySelectorAll("#dtWeek button")].map((b) => b.textContent);
  check(!hodButtons.includes("Change") && !hodButtons.includes("Remove"), "no Change or Remove on a class: " + hodButtons.join());
  check(/read-only|only view/i.test(hod.d.getElementById("dtNotice").textContent) && !hod.d.getElementById("dtNotice").hidden,
    "a notice says the HOD's view is read-only: " + hod.d.getElementById("dtNotice").textContent);
  const anyClass = (await api("GET", "/api/timetable?department_id=" + se.id + "&limit=1", (await login("hod-100301")).token)).data[0];
  const asHod = await api("PUT", "/api/timetable/" + anyClass.id, (await login("hod-100301")).token, { day_of_week: "Friday" });
  check(asHod.status === 403, "the API refuses the HOD's change: " + asHod.status);

  const adm = await open("timetable/dept-timetable.html?department=" + cs.id, "adm-100001", { side: "timetable", wait: 2500 });
  await until(() => /a week/.test(adm.d.getElementById("dtSummary").textContent));
  check(!adm.d.getElementById("dtDeptLabel").hidden && adm.d.getElementById("dtDept").value === String(cs.id), "an admin picks a department (?department=)");
  check(adm.d.getElementById("dtSummary").textContent === "BSCS-3A: 2 classes a week.", "CS: " + adm.d.getElementById("dtSummary").textContent);
  check(adm.d.getElementById("dtShiftLabel").hidden, "no shift filter when no name says one");
  choose(adm.d, "dtDept", "SE");
  await until(() => /sections:/.test(adm.d.getElementById("dtSummary").textContent));
  check(/^\d+ sections: 5 classes a week\.$/.test(adm.d.getElementById("dtSummary").textContent), "then SE: " + adm.d.getElementById("dtSummary").textContent);
  check(adm.errors.length === 0 && hod.errors.length === 0, "no page errors " + adm.errors.concat(hod.errors).join("; "));
}

console.log("6. Mock mode");
{
  const { d } = await open("timetable/dept-timetable.html", null, { mock: true, wait: 1500,
    setup: (w) => w.localStorage.setItem("ttAuthToken", "mock-token-crd-100302") });
  const notice = d.getElementById("dtNotice");
  check(d.getElementById("ttMain").hidden || (!notice.hidden && /Demo mode/.test(notice.textContent)), "a notice, not a broken page");
}

done();
