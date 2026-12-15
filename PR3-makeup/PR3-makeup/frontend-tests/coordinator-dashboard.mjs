// The coordinator's dashboard (html/timetable/coordinator.html): the seven buttons and
// the numbers on them, the four pages a coordinator has (and the three they no longer
// have), other roles kept out, and Book Makeup for any teacher of the department.
// Needs the demo seed (SE coordinator crd-100302) and the backend's
// GET /api/coordinator/dashboard, on a fresh database.
import { open, check, done, sleep, login, API } from "./lib.mjs";

const $ = (d, id) => d.getElementById(id);
const text = (d, id) => $(d, id).textContent;
async function until(fn, ms = 6000) { for (let i = 0; i < ms / 100 && !fn(); i++) await sleep(100); }
const get = (path, token) => fetch(API + path, { headers: { Authorization: "Bearer " + token } });

console.log("1. The dashboard has the seven buttons, with numbers");
{
  const { d, errors } = await open("timetable/coordinator.html", "crd-100302", { side: "timetable", wait: 2000 });
  check($(d, "ttGate").hidden && !$(d, "ttMain").hidden, "the coordinator may open it");
  const links = Object.fromEntries([...d.querySelectorAll("a.co-card")].map((a) => [a.id, a.getAttribute("href")]));
  check(links.coUpload === "department.html#uploads", "Upload opens the uploads tab: " + links.coUpload);
  check(links.coStaff === "department.html#staff", "Manage Staff opens the staff tab: " + links.coStaff);
  check(links.coSwaps === "swap-approvals.html", "Swap Approvals: " + links.coSwaps);
  check(links.coMakeup === "makeup.html", "Book Makeup: " + links.coMakeup);
  check(links.coRooms === "department.html#rooms" && links.coSections === "department.html#sections" &&
    links.coEvents === "department.html#events", "Rooms, Sections and Events open their tabs");
  await until(() => /class/.test(d.querySelector('[data-stat="upload"]').textContent));
  check(/class(es)? in the timetable/.test(d.querySelector('[data-stat="upload"]').textContent), "Upload shows the class count: " + d.querySelector('[data-stat="upload"]').textContent);
  check(/staff member/.test(d.querySelector('[data-stat="staff"]').textContent), "Manage Staff shows the staff count: " + d.querySelector('[data-stat="staff"]').textContent);
  check(/SE/.test(text(d, "coTitle")), "the title names the department: " + text(d, "coTitle"));
  const nav = [...d.querySelectorAll(".tt-nav-links a")].map((a) => a.textContent);
  check(nav.join("|") === "Dashboard|Swap Approvals|Book Makeup|Upload & Manage", "nav is the coordinator's four pages: " + nav.join(", "));
  check(errors.length === 0, "no page errors " + errors.join("; "));
}

console.log("2. Only a coordinator opens the dashboard");
for (const who of ["tr-100201", "hod-100301", "adm-100001"]) {
  const { d } = await open("timetable/coordinator.html", who, { side: "timetable", wait: 1500 });
  check(!$(d, "ttGate").hidden && $(d, "ttMain").hidden, who + " gets the refusal card, not the dashboard");
}
{
  const teacher = await login("tr-100201");
  const coordinator = await login("crd-100302");
  check((await get("/api/coordinator/dashboard", teacher.token)).status === 403, "the API answers a teacher 403");
  const ok = await get("/api/coordinator/dashboard", coordinator.token);
  const data = await ok.json();
  check(ok.status === 200 && data.department.code === "SE" && typeof data.swaps.pending === "number",
    "the API answers the SE coordinator with SE's numbers");
}

console.log("3. The pages a coordinator no longer has");
for (const page of ["timetable.html", "empty-rooms.html", "dept-timetable.html"]) {
  const { d } = await open("timetable/" + page, "crd-100302", { side: "timetable", wait: 1500 });
  check(!$(d, "ttGate").hidden && $(d, "ttMain").hidden, page + ": refused for a coordinator");
}

console.log("4. Book Makeup: the coordinator picks a teacher of the department");
{
  const { w, d, errors } = await open("timetable/makeup.html", "crd-100302", { side: "timetable", wait: 2500 });
  check(!$(d, "mkTeacherRow").hidden, "the Teacher picker is shown");
  const teachers = [...$(d, "mkTeacher").options].filter((o) => o.value);
  check(teachers.length > 0, "it lists the department's teachers: " + teachers.length);
  check(/Choose a teacher first/.test($(d, "mkClass").textContent), "no classes until a teacher is picked");
  $(d, "mkFind").click();
  await sleep(300);
  check(/Choose a teacher first/.test(text(d, "mkMsg")), "searching without a teacher is refused in the page: " + text(d, "mkMsg"));
  $(d, "mkTeacher").value = teachers[0].value;
  $(d, "mkTeacher").dispatchEvent(new w.Event("change"));
  await until(() => !/Choose a teacher first/.test($(d, "mkClass").textContent));
  check(!/Choose a teacher first/.test($(d, "mkClass").textContent), "the class list is that teacher's: " + $(d, "mkClass").textContent.trim().slice(0, 60));
  check(/department/.test(text(d, "mkBookedTitle")), "the booked list is the department's: " + text(d, "mkBookedTitle"));
  check(errors.length === 0, "no page errors " + errors.join("; "));
}
{
  const { d } = await open("timetable/makeup.html", "tr-100201", { side: "timetable", wait: 2000 });
  check($(d, "mkTeacherRow").hidden, "a teacher has no Teacher picker (books for themselves)");
}

done();
