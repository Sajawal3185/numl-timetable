// Coordinator Management (html/timetable/coordinator-management.html), R23-R28 of
// web_hod.docx: the HOD sees their department's teachers and its coordinator,
// removes the coordinator and appoints another; the change shows on that person's
// next request. Q1: one coordinator per department; Q8: nobody else's role.
// Needs the demo seed (SE: HOD hod-100301 "Ms. Sara Khan", coordinator crd-100302
// "Mr. Kamran Shah", teacher tr-100201 "Dr. Ahmed Raza"; CS teacher tr-200401
// "Dr. Usman Ali") against a fresh database.
import { open, check, done, sleep, login, API } from "./lib.mjs";

const $ = (d, id) => d.getElementById(id);
const text = (d, id) => $(d, id).textContent;
async function until(fn, ms = 4000) {
  for (let t = 0; t < ms; t += 100) {
    if (fn()) return true;
    await sleep(100);
  }
  return fn();
}
const rows = (d) => [...$(d, "cmTable").querySelectorAll("tbody tr")];
const rowOf = (d, name) => rows(d).find((tr) => tr.cells[0].textContent === name);
const buttonIn = (tr, label) => tr && [...tr.querySelectorAll("button")].find((b) => b.textContent === label);
const roleOf = async (session) =>
  (await (await fetch(API + "/api/auth/me", { headers: { Authorization: "Bearer " + session.token } })).json()).role;
const navLabels = (d) => [...d.querySelectorAll(".tt-nav-links a")].map((a) => a.textContent);

const kamran = await login("crd-100302");
const raza = await login("tr-100201");

console.log("1. The HOD's page: SE's teachers and coordinator, one coordinator at a time");
{
  const { w, d, errors } = await open("timetable/coordinator-management.html", "hod-100301", { side: "timetable", wait: 2000 });
  await until(() => rows(d).length >= 2);
  check(!$(d, "ttMain").hidden, "the HOD may open it");
  check(navLabels(d).includes("Coordinator Management"), "the nav has Coordinator Management");
  check(/Software Engineering \(SE\)/.test(text(d, "cmTitle")), "title names the department: " + text(d, "cmTitle"));
  const names = rows(d).map((tr) => tr.cells[0].textContent);
  check(names[0] === "Mr. Kamran Shah" && names.includes("Dr. Ahmed Raza"), "coordinator first, then the teachers: " + names.join(", "));
  check(!names.includes("Ms. Sara Khan") && !names.includes("Dr. Usman Ali") && !names.includes("Admin Office"),
    "not the HOD, not CS's teacher, not the admin");
  check(rowOf(d, "Mr. Kamran Shah").cells[1].textContent === "Coordinator", "the coordinator's role is shown");
  const make = buttonIn(rowOf(d, "Dr. Ahmed Raza"), "Make coordinator");
  check(!!make && make.disabled && /already has a coordinator \(Mr\. Kamran Shah\)/.test(make.title),
    "Make coordinator is closed while SE has one");
  check(/Remove the current coordinator first/.test(text(d, "cmMsg")), "and why, without a tooltip: " + text(d, "cmMsg"));

  // Cancel first: nothing changes.
  let asked = "";
  w.confirm = (m) => { asked = m; return false; };
  buttonIn(rowOf(d, "Mr. Kamran Shah"), "Remove as coordinator").click();
  await sleep(600);
  check(/Remove Mr\. Kamran Shah as coordinator of SE\?/.test(asked), "the confirm names them: " + asked);
  check(await roleOf(kamran) === "coordinator", "Cancel changes nothing");

  w.confirm = () => true;
  buttonIn(rowOf(d, "Mr. Kamran Shah"), "Remove as coordinator").click();
  await until(() => /Mr\. Kamran Shah is a teacher now/.test(text(d, "cmMsg")));
  check(/Mr\. Kamran Shah is a teacher now/.test(text(d, "cmMsg")), "removed: " + text(d, "cmMsg"));
  // R27: the same token's next request is a teacher's
  check(await roleOf(kamran) === "teacher", "Kamran's next /api/auth/me says teacher");

  const open2 = buttonIn(rowOf(d, "Dr. Ahmed Raza"), "Make coordinator");
  check(!!open2 && !open2.disabled, "Make coordinator opens once SE has none");
  open2.click();
  await until(() => /Dr\. Ahmed Raza is now the coordinator of SE/.test(text(d, "cmMsg")));
  check(/Dr\. Ahmed Raza is now the coordinator of SE/.test(text(d, "cmMsg")), "appointed: " + text(d, "cmMsg"));
  check(await roleOf(raza) === "coordinator", "Raza's next /api/auth/me says coordinator");
  check(rowOf(d, "Dr. Ahmed Raza").cells[1].textContent === "Coordinator" && rows(d)[0].cells[0].textContent === "Dr. Ahmed Raza",
    "the list shows the new coordinator first");
  check(errors.length === 0, "no page errors " + errors.join("; "));
}

console.log("2. The UI follows on the next page load, same tokens (R27, R28)");
{
  const asRaza = await open("timetable/department.html", raza, { side: "timetable", wait: 2000 });
  check(!asRaza.d.getElementById("ttMain").hidden && navLabels(asRaza.d).includes("Department"),
    "the new coordinator opens My Department");
  const asKamran = await open("timetable/department.html", kamran, { side: "timetable", wait: 2000 });
  check(asKamran.d.getElementById("ttMain").hidden && /not available for your role/.test(asKamran.d.getElementById("ttGate").textContent),
    "the old coordinator gets the refusal card");
  check(!navLabels(asKamran.d).includes("Department"), "and no Department link");
}

console.log("3. Only the HOD has the page");
// after section 1 Raza (tr-100201) is the coordinator and Kamran (crd-100302) a teacher
for (const who of ["crd-100302", "tr-100201", "adm-100001"]) {
  const { d, errors } = await open("timetable/coordinator-management.html", who, { side: "timetable", wait: 1500 });
  check($(d, "ttMain").hidden && /not available for your role/.test(text(d, "ttGate")), who + ": the refusal card");
  check(!navLabels(d).includes("Coordinator Management"), who + ": no nav link");
  check(errors.length === 0, who + ": no page errors " + errors.join("; "));
}

console.log("4. Mock mode: the nav only (Q13)");
{
  const { d } = await open("timetable/coordinator-management.html", null, { mock: true, wait: 1500,
    // a mock session for the HOD (mock users.json id 3), as tt-mock.js's login stores it
    setup: (w) => { w.sessionStorage.setItem("ttMockSessions", JSON.stringify({ "mock-hod": 3 })); w.localStorage.setItem("ttAuthToken", "mock-hod"); } });
  check(navLabels(d).includes("Coordinator Management"), "the HOD's nav has the link");
  check(!$(d, "cmNotice").hidden && /Demo mode/.test(text(d, "cmNotice")), "a notice, not a broken page: " + text(d, "cmNotice"));
}

done();
