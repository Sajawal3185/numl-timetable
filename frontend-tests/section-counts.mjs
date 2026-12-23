// Student counts (department.html, Sections tab) and the makeup page's message
// when a section has none. A timetable upload makes a section without a count
// (as on staging, 6 Dec): the makeup search says so in plain words, the
// coordinator types the number, and the search works. Needs the demo seed
// (SE: BSSE-5A 45 students, BSSE-5B 38; teacher tr-100201 = Dr. Ahmed Raza) on a
// fresh database, and the backend's PUT /api/sections/{id}.
import { open, check, done, submit, sleep, login, choose, API } from "./lib.mjs";

const $ = (d, id) => d.getElementById(id);
const text = (d, id) => $(d, id).textContent;
const NEW = "BSSE - B34 VI-A-Mor";

async function until(fn, ms = 5000) {
  for (let t = 0; t < ms; t += 100) {
    if (fn()) return true;
    await sleep(100);
  }
  return fn();
}

const admin = await login("adm-100001");
const auth = { Authorization: "Bearer " + admin.token, Accept: "application/json" };
const se = (await (await fetch(API + "/api/departments", { headers: auth })).json()).find((x) => x.code === "SE");
const seSections = async () => (await fetch(API + "/api/sections?department_id=" + se.id, { headers: auth })).json();

// A timetable upload makes BSSE - B34 VI-A-Mor, with no student count (the file doesn't say it).
{
  const form = new FormData();
  form.append("department_code", "SE");
  form.append("dry_run", "false");
  form.append("file", new File(["Section,Day,Start,End,Course Code,Course Title,Teacher,Room\n" +
    NEW + ",Thursday,10:00,11:30,UXDLAB,UXD Lab,Dr. Ahmed Raza,R-101\n"], "se.csv"));
  const r = await fetch(API + "/api/timetable/import", { method: "POST", headers: auth, body: form });
  const made = (await seSections()).find((s) => s.name === NEW);
  check(r.status === 200 && made && made.student_count === null, "the upload made " + NEW + " with no student count: " + r.status);
}

console.log("1. The makeup search says what is missing");
{
  const { w, d, errors } = await open("timetable/makeup.html", "tr-100201", { side: "timetable", wait: 2500 });
  await until(() => [...$(d, "mkClass").options].some((o) => o.textContent.includes(NEW)));
  choose(d, "mkClass", NEW);
  submit(w, $(d, "mkForm"));
  await until(() => /student count/.test(text(d, "mkMsg")));
  check(text(d, "mkMsg").startsWith(NEW + " has no student count yet") && !/Please check the form|None/.test(text(d, "mkMsg")),
    "the server's sentence, as it is: " + text(d, "mkMsg"));
  check(/Department page \(Sections\)/.test(text(d, "mkMsg")), "and where to set it");
  check(errors.length === 0, "no page errors " + errors.join("; "));
}

console.log("2. The coordinator types the number on the Sections tab");
{
  const { w, d, errors } = await open("timetable/department.html?#sections", "crd-100302", { side: "timetable", wait: 2500 });
  await until(() => $(d, "dpSectionsTable").querySelectorAll("tbody tr").length >= 3);
  check(!$(d, "dpSections").hidden && $(d, "dpTabSections").getAttribute("aria-selected") === "true", "#sections opens the Sections tab");
  const rows = [...$(d, "dpSectionsTable").querySelectorAll("tbody tr")];
  const rowOf = (name) => rows.find((tr) => tr.cells[0].textContent === name);
  const inputOf = (name) => rowOf(name).querySelector("input");
  check(rows.length === 3 && inputOf("BSSE-5A").value === "45" && inputOf("BSSE-5B").value === "38" && inputOf(NEW).value === "",
    "SE's sections with their counts: " + rows.map((r) => r.cells[0].textContent).join(", "));
  check(rowOf(NEW).classList.contains("dp-missing") && !$(d, "dpSectionsWarn").hidden &&
    /1 of 3 sections have no student count/.test(text(d, "dpSectionsWarn")), "the missing one is marked and counted: " + text(d, "dpSectionsWarn"));

  $(d, "dpSectionsSaveAll").click();
  await sleep(200);
  check(text(d, "dpSectionsMsg") === "Nothing changed.", "Save all with nothing changed");

  inputOf(NEW).value = "0";
  [...rowOf(NEW).querySelectorAll("button")].find((b) => b.textContent === "Save").click();
  await sleep(200);
  check(/1 to 1000/.test(text(d, "dpSectionsMsg")), "0 refused in the page: " + text(d, "dpSectionsMsg"));

  // two at once: the new one, and BSSE-5B's corrected
  inputOf(NEW).value = "42";
  inputOf("BSSE-5B").value = "40";
  $(d, "dpSectionsSaveAll").click();
  await until(() => /sections saved/.test(text(d, "dpSectionsMsg")));
  check(text(d, "dpSectionsMsg") === "2 sections saved." && $(d, "dpSectionsWarn").hidden, "saved, and the warning is gone: " + text(d, "dpSectionsMsg"));
  const now = await seSections();
  check(now.find((s) => s.name === NEW).student_count === 42 && now.find((s) => s.name === "BSSE-5B").student_count === 40 &&
    now.find((s) => s.name === "BSSE-5A").student_count === 45, "the server has 42 and 40; BSSE-5A untouched");

  // Enter saves one row
  const fresh = () => [...$(d, "dpSectionsTable").querySelectorAll("tbody tr")].find((tr) => tr.cells[0].textContent === "BSSE-5A").querySelector("input");
  fresh().value = "46";
  fresh().dispatchEvent(new w.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await until(() => /BSSE-5A saved/.test(text(d, "dpSectionsMsg")));
  check(text(d, "dpSectionsMsg") === "BSSE-5A saved.", "Enter saves the row: " + text(d, "dpSectionsMsg"));
  check(errors.length === 0, "no page errors " + errors.join("; "));
}

console.log("3. The makeup search works now");
{
  const { w, d } = await open("timetable/makeup.html", "tr-100201", { side: "timetable", wait: 2500 });
  await until(() => [...$(d, "mkClass").options].some((o) => o.textContent.includes(NEW)));
  choose(d, "mkClass", NEW);
  submit(w, $(d, "mkForm"));
  await until(() => /free slot/.test(text(d, "mkMsg")));
  check(/\d+ free slots? found/.test(text(d, "mkMsg")) && !/^0 /.test(text(d, "mkMsg")), "slots found: " + text(d, "mkMsg"));
  check($(d, "mkDuration").value === "50", "one period (50 minutes) is the default");
  // its shift is its own class's hours (it is the only Mor section): 10:00 to 11:30
  const shown = $(d, "mkResults").textContent.replace(/\s+/g, " ");
  check(/10:00/.test(shown) && !/(08|09|12|13|14|15|16):\d\d/.test(shown), "only times inside the section's hours: " + shown.slice(0, 120));
  // three hours never fit in that shift: the page says why, not "0 free slots found"
  $(d, "mkDuration").value = "180";
  submit(w, $(d, "mkForm"));
  await until(() => /No free slot/.test(text(d, "mkMsg")));
  check(/^No free slot this week: within the section's class hours/.test(text(d, "mkMsg")) && /shorter duration\.$/.test(text(d, "mkMsg")),
    "an empty result explains itself: " + text(d, "mkMsg"));
}

console.log("4. Neither a HOD (Q7, web_hod.docx) nor a teacher changes a count");
{
  const hod = await open("timetable/department.html?#sections", "hod-100301", { side: "timetable", wait: 2500 });
  check(/not available for your role/.test(hod.d.getElementById("ttGate").textContent) && hod.d.getElementById("ttMain").hidden,
    "the HOD gets the refusal card, no Sections tab");
  const id = (await seSections()).find((s) => s.name === NEW).id;
  for (const who of ["hod-100301", "tr-100201"]) {
    const user = await login(who);
    const r = await fetch(API + "/api/sections/" + id, { method: "PUT",
      headers: { Authorization: "Bearer " + user.token, Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify({ student_count: 5 }) });
    check(r.status === 403, who + "'s PUT is refused: " + r.status);
  }
}

done();
