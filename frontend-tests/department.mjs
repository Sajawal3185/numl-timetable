// My Department (html/timetable/department.html): a coordinator's staff, uploads,
// rooms and events, and no role buttons (Q8); a HOD refused the page; an admin
// with a department picker who sets the HOD. Needs the demo seed (SE coordinator crd-100302, HOD
// hod-100301, teacher tr-100201, record "Mr. Bilal Ahmed" with no account)
// against a fresh database, and a backend with the coordinator role (#136),
// department lists (#137) and teacher signup (#138).
import { open, check, done, submit, sleep, login, API } from "./lib.mjs";

const $ = (d, id) => d.getElementById(id);
const text = (d, id) => $(d, id).textContent;

/* Waits until fn() is true (the page loads in the background), up to ms. */
async function until(fn, ms = 4000) {
  for (let t = 0; t < ms; t += 100) {
    if (fn()) return true;
    await sleep(100);
  }
  return fn();
}

const rows = (d, tableId) => [...$(d, tableId).querySelectorAll("tbody tr")];
const rowOf = (d, tableId, name) => rows(d, tableId).find((tr) => tr.cells[0].textContent.startsWith(name));
const buttonIn = (tr, label) => [...tr.querySelectorAll("button")].find((b) => b.textContent === label);

async function api(method, path, token, body) {
  const r = await fetch(API + path, {
    method, headers: { Accept: "application/json", "Content-Type": "application/json", Authorization: "Bearer " + token },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  return { status: r.status, data: r.status === 204 ? null : await r.json() };
}

function chooseFile(w, d, name, content) {
  Object.defineProperty($(d, "dpFile"), "files", { value: [new File([content], name)], configurable: true });
  $(d, "dpFile").dispatchEvent(new w.Event("change"));
}

const admin = await login("adm-100001");
const se = (await api("GET", "/api/departments", admin.token)).data.find((x) => x.code === "SE");

// A teacher who signed up (made here through the admin API, which is the same account shape).
const made = await api("POST", "/api/auth/users", admin.token,
  { name: "Ms. New Teacher", identifier: "new.teacher@numl.edu.pk", password: "teacher-pass-1", role: "teacher", department_id: se.id });
check(made.status === 201, "a new SE teacher account exists: " + made.status);

console.log("1. The coordinator's department page");
{
  const { w, d, errors } = await open("timetable/department.html", "crd-100302", { side: "timetable", wait: 2000 });
  await until(() => rows(d, "dpStaffTable").length >= 4);
  check(/My Department: Software Engineering \(SE\)/.test(text(d, "dpTitle")), "title: " + text(d, "dpTitle"));
  const tabs = [...d.querySelectorAll(".dp-tab")].filter((t) => !t.hidden).map((t) => t.textContent);
  check(tabs.join() === "Staff,Uploads,Rooms,Sections,Events" && !$(d, "dpStaff").hidden, "five tabs, Staff open: " + tabs.join());
  // Tabs: selected state, panel links, one tab stop, arrow keys
  const tabEls = [...d.querySelectorAll(".dp-tab")];
  check(tabEls.every((t) => $(d, t.getAttribute("aria-controls")).getAttribute("aria-labelledby") === t.id) &&
    tabEls.map((t) => t.getAttribute("aria-selected") + t.tabIndex).join() === "true0,false-1,false-1,false-1,false-1",
    "tabs: aria-controls, aria-labelledby, aria-selected, one tab stop");
  tabEls[0].focus();
  tabEls[0].dispatchEvent(new w.KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
  check(d.activeElement === tabEls[4] && !$(d, "dpEvents").hidden, "Left from the first tab wraps to Events");
  tabEls[3].dispatchEvent(new w.KeyboardEvent("keydown", { key: "Home", bubbles: true }));
  check(d.activeElement === tabEls[0] && !$(d, "dpStaff").hidden, "Home goes back to Staff");
  const labels = [...d.querySelectorAll("nav a")].map((a) => a.textContent);
  check(labels.includes("Department"), "the nav has Department");

  const names = rows(d, "dpStaffTable").map((tr) => tr.cells[0].textContent.replace(/Rename$/, ""));
  check(names[0] === "Mr. Kamran Shah" && names.includes("Ms. Sara Khan") && names.includes("Ms. New Teacher"),
    "staff, coordinator first: " + names.join(", "));
  check(rowOf(d, "dpStaffTable", "Mr. Kamran Shah").textContent.includes("You"), "your own row can't be changed");
  const fresh = rowOf(d, "dpStaffTable", "Ms. New Teacher");
  // Q8 (web_hod.docx, 18 Dec): a coordinator sets no role. The HOD appoints the
  // coordinator (Coordinator Management), an admin sets the HOD.
  const roleButtons = ["Make HOD", "Make coordinator", "Back to teacher", "Hand over coordinator"];
  check(rows(d, "dpStaffTable").every((tr) => roleButtons.every((b) => !buttonIn(tr, b))),
    "no role buttons for the coordinator (Q8)");
  check(/HOD: Ms. Sara Khan · Coordinator: Mr. Kamran Shah/.test(text(d, "dpStaffMsg")), "summary: " + text(d, "dpStaffMsg"));
  check(/The HOD appoints the coordinator and an admin sets the HOD\./.test(text(d, "dpStaffMsg")), "and who changes roles, without a tooltip");

  // link the new teacher to the record that had no account
  const select = fresh.querySelector("select");
  const bilal = [...select.options].find((o) => o.textContent === "Mr. Bilal Ahmed");
  check(!!bilal && ![...select.options].some((o) => o.textContent === "Dr. Ahmed Raza"),
    "the picker offers unlinked records only (and none linked to someone else)");
  select.value = bilal.value;
  select.dispatchEvent(new w.Event("change"));
  await until(() => /is linked to the record Mr. Bilal Ahmed/.test(text(d, "dpStaffMsg")));
  check(/is linked to the record Mr. Bilal Ahmed/.test(text(d, "dpStaffMsg")), "linked: " + text(d, "dpStaffMsg"));
  const records = (await api("GET", "/api/teachers?department_id=" + se.id, admin.token)).data;
  check(records.find((r) => r.name === "Mr. Bilal Ahmed").user_id === made.data.id, "the record points at the account");

  // uploads: check first, then save
  [...d.querySelectorAll(".dp-tab")].find((t) => t.textContent === "Uploads").click();
  check(!$(d, "dpUploads").hidden && $(d, "dpStaff").hidden, "the Uploads tab opens");
  $(d, "dpKind").value = "sections";
  $(d, "dpKind").dispatchEvent(new w.Event("change"));
  check(/semester and students/.test(text(d, "dpKindHint")), "the hint names the columns");
  chooseFile(w, d, "sections.csv", "Section,Semester,Students\nBSSE-9A,9,41\nBSSE-9B,9,0\n");
  submit(w, $(d, "dpUploadForm"));
  await until(() => !!$(d, "dpReportCard"));
  check(/Check: nothing saved yet/.test(text(d, "dpReport")) && /2 rows read: 1 new/.test(text(d, "dpReport")),
    "dry-run report: " + text(d, "dpReport").slice(0, 120));
  check(/student count should be a whole number/.test(text(d, "dpReport")), "the bad row is listed");
  check(!$(d, "dpSave").disabled, "Save opens after a good check");
  // Another file or kind after the check: the check no longer applies.
  chooseFile(w, d, "other.csv", "Section,Semester,Students\nBSSE-9Z,9,10\n");
  check($(d, "dpSave").disabled && !$(d, "dpReportCard"), "a new file closes Save and clears the report");
  check(/Check file again/.test(text(d, "dpUploadMsg")), "a new file asks for Check file again: " + text(d, "dpUploadMsg"));
  chooseFile(w, d, "sections.csv", "Section,Semester,Students\nBSSE-9A,9,41\nBSSE-9B,9,0\n");
  submit(w, $(d, "dpUploadForm"));
  await until(() => !$(d, "dpSave").disabled);
  $(d, "dpKind").value = "courses";
  $(d, "dpKind").dispatchEvent(new w.Event("change"));
  check($(d, "dpSave").disabled && !$(d, "dpReportCard"), "another kind closes Save too");
  check(/category changed.*Check file again/.test(text(d, "dpUploadMsg")), "a new category asks for Check file again: " + text(d, "dpUploadMsg"));
  $(d, "dpSave").disabled = false;   // even if Save were switched on by hand, an unchecked choice is not sent
  $(d, "dpSave").click();
  await sleep(300);
  check(/Check file again/.test(text(d, "dpUploadMsg")) && $(d, "dpSave").disabled, "Save does nothing for a choice that was not checked");
  $(d, "dpKind").value = "sections";
  $(d, "dpKind").dispatchEvent(new w.Event("change"));
  submit(w, $(d, "dpUploadForm"));
  await until(() => !$(d, "dpSave").disabled);
  const before = (await api("GET", "/api/sections?department_id=" + se.id, admin.token)).data.length;
  $(d, "dpSave").click();
  await until(() => /^Saved/.test(text(d, "dpUploadMsg")));
  const after = (await api("GET", "/api/sections?department_id=" + se.id, admin.token)).data;
  check(after.length === before + 1 && after.some((s) => s.name === "BSSE-9A" && s.student_count === 41), "saved: BSSE-9A, 41 students");
  check($(d, "dpSave").disabled, "Save closes again until the next check");

  // A list picked as the wrong kind: the server refuses it, the page shows why, nothing opens.
  chooseFile(w, d, "teachers.csv", "Name,Email\nDr. Wrong Pick,wrong.pick@numl.edu.pk\n");
  submit(w, $(d, "dpUploadForm"));
  await until(() => /looks like a teachers list, not a sections list/.test(text(d, "dpUploadMsg")));
  check(/Choose the matching category/.test(text(d, "dpUploadMsg")), "a teachers file picked as Sections is refused with the right kind named: " + text(d, "dpUploadMsg"));   // #26's wording
  check($(d, "dpSave").disabled && !$(d, "dpReportCard"), "and Save stays closed with no report");
  check(!$(d, "dpCheck").disabled, "and Check file can be used again");

  // the timetable goes to its own endpoint, with SE's code
  $(d, "dpKind").value = "timetable";
  $(d, "dpKind").dispatchEvent(new w.Event("change"));
  chooseFile(w, d, "se.csv", "Section,Day,Start,End,Course Code,Course Title,Teacher,Room\n" +
    "BSSE-9A,Monday,16:00,17:30,SE-499,Final Year Project,Dr. Ahmed Raza,R-950\n");
  submit(w, $(d, "dpUploadForm"));
  await until(() => !!$(d, "dpReportCard"));
  check(/1 of 1 classes can be loaded/.test(text(d, "dpReport")), "timetable check: " + text(d, "dpReport").slice(0, 80));
  $(d, "dpSave").click();
  await until(() => /^Saved/.test(text(d, "dpUploadMsg")));
  check(/1 classes added/.test(text(d, "dpReport")) && /R-950/.test(text(d, "dpReport")), "timetable saved: " + text(d, "dpReport").slice(0, 160));
  const newRoom = (await api("GET", "/api/rooms?search=R-950", admin.token)).data[0];
  check(newRoom && newRoom.department_id === se.id && newRoom.capacity === null, "its new room is SE's, capacity unknown");

  // rooms: there is no Add a room form; change the capacity of the room the upload just made (R-950)
  [...d.querySelectorAll(".dp-tab")].find((t) => t.textContent === "Rooms").click();
  check($(d, "dpRoomForm").hidden, "no Add a room form for a coordinator");
  check((await api("POST", "/api/rooms", (await login("crd-100302")).token, { name: "SE-LAB-9", capacity: 30 })).status === 403, "  and the server refuses a coordinator's new room");
  await until(() => !!rowOf(d, "dpRoomsTable", "R-950"));
  const lab = rowOf(d, "dpRoomsTable", "R-950");
  check(!!lab && newRoom.department_id === se.id, "the uploaded room is listed (SE's)");
  check(![...$(d, "dpRoomsTable").querySelectorAll("th")].some((th) => th.textContent === "Belongs to"), "no Belongs to column for a coordinator");
  lab.querySelector("input[type=number]").value = "35";
  buttonIn(lab, "Save").click();   // no building yet: not saved
  check(/R-950: enter the capacity \(seats\) and the building/.test(text(d, "dpRoomsMsg")), "not saved without the building: " + text(d, "dpRoomsMsg"));
  check((await api("GET", "/api/rooms?department_id=" + se.id + "&limit=500", admin.token)).data.find((r) => r.name === "R-950").capacity === null, "  nothing was saved");
  lab.querySelector("input[type=text]").value = "Block C";
  buttonIn(lab, "Save").click();
  await until(() => /R-950 saved/.test(text(d, "dpRoomsMsg")));
  const rooms = (await api("GET", "/api/rooms?department_id=" + se.id + "&limit=500", admin.token)).data;
  check(rooms.find((r) => r.name === "R-950").capacity === 35, "capacity saved: 35");
  check(!rows(d, "dpRoomsTable").some((tr) => tr.classList.contains("dp-shared")) &&
    rows(d, "dpRoomsTable").every((tr) => !!tr.querySelector("input[type=number]")), "a coordinator can change every room's seats, shared ones too");

  // events: add, then delete
  [...d.querySelectorAll(".dp-tab")].find((t) => t.textContent === "Events").click();
  $(d, "dpEvTitle").value = "SE project expo"; $(d, "dpEvStart").value = "2026-12-20"; $(d, "dpEvLocation").value = "Main hall";
  check($(d, "dpEvWideLabel").hidden, "no university-wide box for a coordinator");
  submit(w, $(d, "dpEventForm"));
  await until(() => !!rowOf(d, "dpEventsTable", "SE project expo"));
  const ev = rowOf(d, "dpEventsTable", "SE project expo");
  check(!!ev && ev.cells[4].textContent === "SE", "the event is SE's");
  buttonIn(ev, "Delete").click();
  await until(() => !rowOf(d, "dpEventsTable", "SE project expo"));
  check(!rowOf(d, "dpEventsTable", "SE project expo"), "deleted");
  check(errors.length === 0, "no page errors " + errors.join("; "));
}

console.log("2. A HOD: no Department page (Q7, web_hod.docx: no rooms, events, sections or uploads)");
{
  const hod = await login("hod-100301");
  const { d, errors } = await open("timetable/department.html", hod, { side: "timetable", wait: 2000 });
  check(/not available for your role/.test(text(d, "ttGate")) && $(d, "ttMain").hidden, "a HOD gets the refusal card");
  check(![...d.querySelectorAll(".tt-nav-links a")].some((a) => a.textContent === "Department"), "and no Department link");
  check(errors.length === 0, "no page errors " + errors.join("; "));
  // and the API refuses every write the page used to offer the HOD
  const writes = await Promise.all([
    api("POST", "/api/rooms", hod.token, { name: "HOD-ROOM", capacity: 30 }),
    api("POST", "/api/events", hod.token, { title: "HOD event", event_type: "deadline", start_date: "2026-12-30", department_id: se.id }),
    api("PUT", "/api/sections/" + (await api("GET", "/api/sections?department_id=" + se.id, hod.token)).data[0].id, hod.token, { student_count: 50 })
  ]);
  check(writes.every((r) => r.status === 403), "rooms, events, sections: 403 for the HOD: " + writes.map((r) => r.status).join());

  // R23-R28: the HOD sees the department's teachers and coordinator (Coordinator
  // Management) and changes only who is coordinator; the rest stays refused.
  const teachers = (await api("GET", "/api/admin/users?role=teacher&department_id=" + se.id, admin.token)).data;
  const raza = teachers.find((u) => u.name === "Dr. Ahmed Raza");
  const bilal = (await api("GET", "/api/teachers?department_id=" + se.id, admin.token)).data.find((r) => r.name === "Mr. Bilal Ahmed");
  const list = await api("GET", "/api/admin/users?department_id=" + se.id, hod.token);
  check(list.status === 200 && list.data.length > 0 && list.data.every((u) => u.role === "teacher" || u.role === "coordinator"),
    "a HOD lists SE's teachers and coordinator only: " + list.status + " " + [...new Set((list.data || []).map((u) => u.role))].join());
  const asHod = await Promise.all([
    api("PUT", "/api/admin/users/" + raza.id, hod.token, { role: "hod" }),
    api("PUT", "/api/admin/users/" + raza.id, hod.token, { teacher_id: bilal.id })
  ]);
  check(asHod.every((r) => r.status === 403), "a HOD's token gets 403 on make HOD and link: " + asHod.map((r) => r.status).join());
}

console.log("3. An admin picks the department");
{
  const { w, d } = await open("timetable/department.html?department=" + se.id, "adm-100001", { side: "timetable", wait: 2000 });
  await until(() => rows(d, "dpStaffTable").length > 0);
  check(!$(d, "dpPick").hidden && $(d, "dpDept").value === String(se.id), "the picker shows SE");
  const teacher = rowOf(d, "dpStaffTable", "Dr. Ahmed Raza");
  check(buttonIn(teacher, "Make coordinator").disabled, "Make coordinator is closed while SE has one");
  check(buttonIn(teacher, "Make HOD").disabled && /already has a HOD \(Ms. New Teacher\)/.test(buttonIn(teacher, "Make HOD").title),
    "an admin sees Make HOD, closed while SE has a HOD");
  check(!!buttonIn(rowOf(d, "dpStaffTable", "Ms. New Teacher"), "Back to teacher"), "an admin can send the HOD back to teacher");
  const raza = (await api("GET", "/api/admin/users?role=teacher&department_id=" + se.id, admin.token)).data.find((u) => u.name === "Dr. Ahmed Raza");
  const twice = await api("PUT", "/api/admin/users/" + raza.id, admin.token, { role: "coordinator" });
  check(twice.status === 409 && /already has a coordinator/.test(twice.data.detail), "the API refuses a second coordinator: " + twice.status + " " + twice.data.detail);

  // a new HOD, set by the admin (a coordinator did this before Q8): the old one back to teacher first
  const fresh = rowOf(d, "dpStaffTable", "Ms. New Teacher");
  check(buttonIn(fresh, "Make HOD").disabled && /already has a HOD \(Ms. Sara Khan\)/.test(buttonIn(fresh, "Make HOD").title),
    "Make HOD is closed while SE has one");
  check(/change the current one back to teacher first/.test(text(d, "dpStaffMsg")), "why Make HOD is closed, without a tooltip");
  buttonIn(rowOf(d, "dpStaffTable", "Ms. Sara Khan"), "Back to teacher").click();
  await until(() => /Ms. Sara Khan is a teacher again/.test(text(d, "dpStaffMsg")));
  const makeHod = buttonIn(rowOf(d, "dpStaffTable", "Ms. New Teacher"), "Make HOD");
  check(!makeHod.disabled, "Make HOD opens once SE has no HOD");
  makeHod.click();
  await until(() => /now the HOD of SE/.test(text(d, "dpStaffMsg")));
  check(/Ms. New Teacher is now the HOD of SE/.test(text(d, "dpStaffMsg")), "HOD set: " + text(d, "dpStaffMsg"));

  // A check made for SE must not be saved into CS.
  [...d.querySelectorAll(".dp-tab")].find((t) => t.textContent === "Uploads").click();
  $(d, "dpKind").value = "sections";
  $(d, "dpKind").dispatchEvent(new w.Event("change"));
  chooseFile(w, d, "sections.csv", "Section,Semester,Students\nBSSE-9C,9,30\n");
  submit(w, $(d, "dpUploadForm"));
  await until(() => !$(d, "dpSave").disabled);
  check(!$(d, "dpEvWideLabel").hidden, "an admin may add university-wide events");
  const cs = [...$(d, "dpDept").options].find((o) => /\(CS\)/.test(o.textContent));
  $(d, "dpDept").value = cs.value;
  $(d, "dpDept").dispatchEvent(new w.Event("change"));
  await until(() => /Computer Science/.test(text(d, "dpTitle")));
  check(/Department: Computer Science \(CS\)/.test(text(d, "dpTitle")), "switched to CS: " + text(d, "dpTitle"));
  check($(d, "dpSave").disabled && !$(d, "dpReportCard") && text(d, "dpUploadMsg") === "", "Save closed and the SE report gone");
  await until(() => !rowOf(d, "dpStaffTable", "Dr. Ahmed Raza"));
  const staff = rows(d, "dpStaffTable").map((tr) => tr.cells[0].textContent.replace(/Rename$/, ""));
  check(!staff.some((n) => /Ahmed Raza|Kamran Shah|Sara Khan/.test(n)), "no SE staff left in the table: " + staff.join(", "));
  check(!rows(d, "dpRoomsTable").some((tr) => /R-950|SE-LAB-9/.test(tr.cells[0].textContent)), "no SE rooms left");
}

console.log("3b. A check that answers after the file, kind or department changed is dropped (Amna's review of #141)");
{
  // Every import answer is held back until the test lets it through.
  const held = [];
  const { w, d, errors } = await open("timetable/department.html?department=" + se.id, "adm-100001", { side: "timetable", wait: 2000,
    setup(w) {
      const real = w.fetch;
      w.fetch = (u, o) => (/\/import(\/|$)/.test(String(u)) ? new Promise((res) => held.push(() => res(real(u, o)))) : real(u, o));
    } });
  await until(() => rows(d, "dpStaffTable").length > 0);
  [...d.querySelectorAll(".dp-tab")].find((t) => t.textContent === "Uploads").click();
  $(d, "dpKind").value = "sections";
  $(d, "dpKind").dispatchEvent(new w.Event("change"));
  const good = "Section,Semester,Students\nBSSE-9D,9,30\n";
  const late = async (change, what) => {
    chooseFile(w, d, "sections.csv", good);
    submit(w, $(d, "dpUploadForm"));
    await until(() => held.length > 0);
    check($(d, "dpSave").disabled, `${what}: Save stays closed while the check runs`);
    check(["dpFile", "dpKind", "dpDept"].every((id) => $(d, id).disabled), `${what}: file, kind and department are locked while it runs`);
    await change();
    held.splice(0).forEach((go) => go());   // the old check answers now
    await sleep(1500);
    check($(d, "dpSave").disabled && !$(d, "dpReportCard"), `${what}: its late answer opens nothing and shows no report`);
    check(["dpFile", "dpKind", "dpDept"].every((id) => !$(d, id).disabled), `${what}: and unlocks them again`);
  };
  await late(() => chooseFile(w, d, "other.csv", "Section,Semester,Students\nBSSE-9E,9,30\n"), "another file");
  await late(() => { $(d, "dpKind").value = "courses"; $(d, "dpKind").dispatchEvent(new w.Event("change")); }, "another kind");
  $(d, "dpKind").value = "sections";
  $(d, "dpKind").dispatchEvent(new w.Event("change"));
  await late(async () => {
    const cs = [...$(d, "dpDept").options].find((o) => /\(CS\)/.test(o.textContent));
    $(d, "dpDept").value = cs.value;
    $(d, "dpDept").dispatchEvent(new w.Event("change"));
    await until(() => /Computer Science/.test(text(d, "dpTitle")));
  }, "another department");
  const sections = (await api("GET", "/api/sections", admin.token)).data;
  check(!sections.some((s) => /BSSE-9D|BSSE-9E/.test(s.name)), "nothing was saved");
  check(errors.length === 0, "no page errors " + errors.join("; "));
}

console.log("3d. A save locks the file, kind and department, and says what it saved and where (Amna's 6 Dec review of #141)");
{
  const held = [];
  let failWith = 0;   // a status to answer the next save with instead of the server's answer
  const { w, d, errors } = await open("timetable/department.html?department=" + se.id, "adm-100001", { side: "timetable", wait: 2000,
    setup(w) {
      const real = w.fetch;
      w.fetch = (u, o) => {
        if (!/\/import(\/|$)/.test(String(u))) return real(u, o);
        const saving = o && o.body && o.body.get && o.body.get("dry_run") === "false";
        if (saving && failWith) {
          const status = failWith;
          failWith = 0;
          return Promise.resolve(new Response(JSON.stringify({ detail: "Upstream timed out" }), { status, headers: { "Content-Type": "application/json" } }));
        }
        return saving ? new Promise((res) => held.push(() => res(real(u, o)))) : real(u, o);
      };
    } });
  await until(() => rows(d, "dpStaffTable").length > 0);
  [...d.querySelectorAll(".dp-tab")].find((t) => t.textContent === "Uploads").click();
  $(d, "dpKind").value = "sections";
  $(d, "dpKind").dispatchEvent(new w.Event("change"));
  chooseFile(w, d, "sections-3d.csv", "Section,Semester,Students\nBSSE-9F,9,33\n");
  submit(w, $(d, "dpUploadForm"));
  await until(() => !$(d, "dpSave").disabled);
  $(d, "dpSave").click();
  await until(() => held.length > 0);
  check(["dpFile", "dpKind", "dpDept", "dpCheck", "dpSave"].every((id) => $(d, id).disabled),
    "while saving, file, kind, department, Check and Save are all locked");
  check(/^Saving sections-3d\.csv \(.+\) for Software Engineering \(SE\)/.test(text(d, "dpUploadMsg")), "  and it says what is being saved: " + text(d, "dpUploadMsg"));
  held.splice(0).forEach((go) => go());
  await until(() => /^Saved/.test(text(d, "dpUploadMsg")));
  check(/^Saved sections-3d\.csv \(.+\) for Software Engineering \(SE\)\.$/.test(text(d, "dpUploadMsg")), "the saved message names the file, kind and department: " + text(d, "dpUploadMsg"));
  check(["dpFile", "dpKind", "dpDept"].every((id) => !$(d, id).disabled), "  and unlocks them");
  const saved = (await api("GET", "/api/sections?department_id=" + se.id, admin.token)).data;
  check(saved.some((s) => s.name === "BSSE-9F" && s.student_count === 33), "  and it really saved BSSE-9F to SE");

  // A gateway error on save: the server may have saved it, so the page says so.
  chooseFile(w, d, "sections-3d2.csv", "Section,Semester,Students\nBSSE-9G,9,34\n");
  submit(w, $(d, "dpUploadForm"));
  await until(() => !$(d, "dpSave").disabled);
  failWith = 504;
  $(d, "dpSave").click();
  await until(() => /may or may not have finished/.test(text(d, "dpUploadMsg")));
  check(/^Saving sections-3d2\.csv \(.+\) for Software Engineering \(SE\) may or may not have finished: .*Save again to make sure; nothing is added twice\.$/.test(text(d, "dpUploadMsg")),
    "a 504 on save says which file and department, and that Save again is safe: " + text(d, "dpUploadMsg"));
  check(!$(d, "dpSave").disabled && ["dpFile", "dpKind", "dpDept"].every((id) => !$(d, id).disabled), "  Save stays open and the selection unlocks");
  check(errors.length === 0, "no page errors " + errors.join("; "));
}

console.log("3c. An admin moves rooms between shared and a department, and runs university-wide events (Amna's review of #141)");
{
  const { w, d, errors } = await open("timetable/department.html?department=" + se.id, "adm-100001", { side: "timetable", wait: 2000 });
  await until(() => rows(d, "dpStaffTable").length > 0);
  [...d.querySelectorAll(".dp-tab")].find((t) => t.textContent === "Rooms").click();
  
  const room = () => rowOf(d, "dpRoomsTable", "Lab-2");   // one table of every room (no folded part)
  await until(() => !!room());
  const lab2 = async () => (await api("GET", "/api/rooms?limit=500", admin.token)).data.find((r) => r.name === "Lab-2");
  check(room().cells[4].textContent === "Shared" && !!room().querySelector("input[type=number]"), "an admin may edit a shared room");
  room().querySelector("input[type=number]").value = "32";
  buttonIn(room(), "Save").click();
  await until(() => /Lab-2 saved/.test(text(d, "dpRoomsMsg")));
  check((await lab2()).capacity === 32, "the shared room's capacity is saved: 32");
  buttonIn(room(), "Give to SE").click();
  await until(() => /Lab-2 belongs to SE now/.test(text(d, "dpRoomsMsg")));
  check((await lab2()).department_id === se.id && room().cells[4].textContent === "SE", "Give to SE: the room is SE's");
  buttonIn(room(), "Make shared").click();
  await until(() => /Lab-2 is a shared room now/.test(text(d, "dpRoomsMsg")));
  check((await lab2()).department_id === null && room().cells[4].textContent === "Shared", "Make shared: shared again");

  [...d.querySelectorAll(".dp-tab")].find((t) => t.textContent === "Events").click();
  $(d, "dpEvTitle").value = "University sports week"; $(d, "dpEvStart").value = "2026-12-21"; $(d, "dpEvEnd").value = "2026-12-24";
  $(d, "dpEvWide").checked = true;
  submit(w, $(d, "dpEventForm"));
  await until(() => !!rowOf(d, "dpEventsTable", "University sports week"));
  const ev = rowOf(d, "dpEventsTable", "University sports week");
  check(!!ev && ev.cells[4].textContent === "Whole university", "a university-wide event is added");
  const stored = async (title) => (await api("GET", "/api/events?limit=500", admin.token)).data.find((e) => e.title === title);
  check((await stored("University sports week")).department_id === null, "  stored with no department");
  buttonIn(ev, "Edit").click();
  check($(d, "dpEvWide").checked && $(d, "dpEvTitle").value === "University sports week", "Edit fills the form, university-wide ticked");
  $(d, "dpEvTitle").value = "University sports gala";
  submit(w, $(d, "dpEventForm"));
  await until(() => !!rowOf(d, "dpEventsTable", "University sports gala"));
  const edited = await stored("University sports gala");
  check(!!edited && edited.department_id === null && edited.end_date === "2026-12-24", "edited, still university-wide");
  buttonIn(rowOf(d, "dpEventsTable", "University sports gala"), "Delete").click();
  await until(() => !rowOf(d, "dpEventsTable", "University sports gala"));
  check(!(await stored("University sports gala")), "deleted");
  check(errors.length === 0, "no page errors " + errors.join("; "));
}

console.log("4. The coordinator can't hand over (Q8, web_hod.docx: the HOD appoints the coordinator)");
{
  const coordinator = await login("crd-100302");
  const { d, errors } = await open("timetable/department.html", coordinator, { side: "timetable", wait: 2000 });
  await until(() => !!rowOf(d, "dpStaffTable", "Dr. Ahmed Raza"));
  check(!buttonIn(rowOf(d, "dpStaffTable", "Dr. Ahmed Raza"), "Hand over coordinator"), "no Hand over button");
  const raza = (await api("GET", "/api/admin/users?role=teacher&department_id=" + se.id, admin.token)).data.find((u) => u.name === "Dr. Ahmed Raza");
  const tried = await api("PUT", "/api/admin/users/" + raza.id, coordinator.token, { role: "coordinator" });
  check(tried.status === 403 && tried.data.detail === "A coordinator can change only name and teacher_id", "the API refuses it: " + tried.status + " " + tried.data.detail);
  const me = await (await fetch(API + "/api/auth/me", { headers: { Authorization: "Bearer " + coordinator.token } })).json();
  const after = (await api("GET", "/api/admin/users?role=teacher&department_id=" + se.id, admin.token)).data.find((u) => u.id === raza.id);
  check(me.role === "coordinator" && after && after.role === "teacher", "nobody's role changed");
  check(errors.length === 0, "no page errors " + errors.join("; "));
}

done();
