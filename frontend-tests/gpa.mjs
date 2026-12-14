// GPA page (html/gpacal.html): saving a semester to the record, the record's
// GPA per semester and CGPA on NUML's scale, a course already saved, a missing
// code, the CGPA tab starting from the record, deleting a course, and mock mode
// (calculator only). Needs a fresh database and the backend with #145 (NUML scale).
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

const rows = (d) => [...$(d, "course-rows").querySelectorAll("tr")];
function fillRow(tr, name, code, grade, credits) {
  tr.querySelector(".course-name").value = name;
  tr.querySelector(".course-code").value = code;
  tr.querySelector(".grade-select").value = grade;
  tr.querySelector(".credit-input").value = String(credits);
}
async function save(d, term) {
  $(d, "save-term").value = term;
  $(d, "save-message").textContent = "";
  $(d, "save-semester").click();
  await sleep(200);
  await until(() => !$(d, "save-semester").disabled && !/Saving/.test(text(d, "save-message")));
  await sleep(300);
}
const termHeads = (d) => [...$(d, "record-terms").querySelectorAll("h3")].map((h) => h.textContent);

const student = await login("se-9244330");

console.log("1. Save a semester to the record");
const { w, d, errors } = await open("gpacal.html", student, { wait: 1500 });
{
  await until(() => !$(d, "record-panel").hidden && text(d, "record-count") === "0");
  check(!$(d, "save-panel").hidden && !$(d, "record-empty").hidden && text(d, "record-cgpa") === "—", "save and record panels, nothing saved yet");

  fillRow(rows(d)[0], "Software Design", "se-311", "A", 3);
  $(d, "add-course").click();
  fillRow(rows(d)[1], "Database Systems", "", "B+", 3);
  await save(d, "Fall 2025");
  check(/Enter the course code of Database Systems/.test(text(d, "save-error")), "a missing code: " + text(d, "save-error"));

  rows(d)[1].querySelector(".course-code").value = "SE-314";
  await save(d, "autumn");
  check(/like Fall 2026/.test(text(d, "save-error")), "a semester in another shape is refused");

  await save(d, "fall   2025");
  await until(() => termHeads(d).length === 1);
  check(/^Saved for Fall 2025: SE-311, SE-314\.$/.test(text(d, "save-message")) && text(d, "save-error") === "", "saved: " + text(d, "save-message"));
  // NUML scale: A 4.00 and B+ 3.50 -> 3.75 (the old backend scale gave B+ 3.33 -> 3.67)
  check(termHeads(d)[0] === "Fall 2025 · GPA 3.75 · 6 credit hours" && text(d, "record-cgpa") === "3.75", "record: " + termHeads(d).join(" | "));
  const codes = [...$(d, "record-terms").querySelectorAll("tbody tr td:first-child")].map((td) => td.textContent).sort();
  check(codes.join() === "SE-311,SE-314", "codes saved in capitals: " + codes.join());

  await save(d, "Fall 2025");
  check(/^Already in your record for Fall 2025: SE-311, SE-314/.test(text(d, "save-message")), "saving again: " + text(d, "save-message"));
}

console.log("2. A second semester, the CGPA tab, deleting a course");
{
  rows(d)[1].querySelector(".remove-course").click();
  fillRow(rows(d)[0], "Final Year Project", "SE-401", "C", 3);
  await save(d, "Spring 2026");
  await until(() => termHeads(d).length === 2);
  // (12 + 10.5 + 6) / 9 = 3.1666... -> 3.17, oldest semester first
  check(termHeads(d).join(" | ") === "Fall 2025 · GPA 3.75 · 6 credit hours | Spring 2026 · GPA 2.00 · 3 credit hours"
    && text(d, "record-cgpa") === "3.17" && text(d, "record-credits") === "9", "two semesters: CGPA " + text(d, "record-cgpa"));

  [...d.querySelectorAll(".tab")].find((t) => t.dataset.tab === "cgpa").click();
  check($(d, "save-panel").classList.contains("hidden"), "the save panel belongs to the semester tab");
  $(d, "use-record").click();
  check($(d, "previous-cgpa").value === "3.17" && $(d, "previous-credits").value === "9", "Use My Saved Record fills 3.17 and 9");

  const fyp = [...$(d, "record-terms").querySelectorAll("tbody tr")].find((tr) => tr.textContent.startsWith("SE-401"));
  fyp.querySelector("button").click();   // confirm() says yes in the tests
  await until(() => termHeads(d).length === 1);
  check(text(d, "record-cgpa") === "3.75" && text(d, "record-count") === "1", "deleted: back to one semester, 3.75");
  check(errors.length === 0, "no page errors " + errors.join("; "));
}

console.log("2b. A request fails in the middle of a save (Eisha's review of #151)");
{
  // The stub answers 500 for one course code, or 403 for every course, while it is set.
  const stub = (w) => {
    const real = w.fetch;
    w.fetch = (u, o) => {
      if (/\/api\/gpa\/records$/.test(String(u)) && o && o.method === "POST" && w.failWith) {
        const code = JSON.parse(o.body).course_code;
        const [status, which] = w.failWith;
        if (which === "*" || which === code) {
          return Promise.resolve(new Response(JSON.stringify({ detail: status === 403 ? "Forbidden" : "Server error" }),
            { status, headers: { "Content-Type": "application/json" } }));
        }
      }
      return real(u, o);
    };
  };
  const { w, d, errors } = await open("gpacal.html", student, { wait: 1500, setup: stub });
  await until(() => !$(d, "record-panel").hidden && text(d, "record-count") === "1");
  fillRow(rows(d)[0], "Compiler Construction", "SE-402", "A", 3);
  $(d, "add-course").click();
  fillRow(rows(d)[1], "Cloud Computing", "SE-403", "B", 3);
  $(d, "add-course").click();
  fillRow(rows(d)[2], "Information Security", "SE-404", "B+", 3);

  w.failWith = [500, "SE-403"];
  await save(d, "Spring 2027");
  await until(() => termHeads(d).length === 2);
  check(text(d, "save-message") === "Saved for Spring 2027: SE-402, SE-404.", "the courses after the failed one are still saved: " + text(d, "save-message"));
  check(/^Not saved: SE-403 \(Server error\)\. Press Save again/.test(text(d, "save-error")), "the failed course is named, with the reason: " + text(d, "save-error"));
  const spring = () => [...$(d, "record-terms").querySelectorAll(".record-term")].find((t) => /Spring 2027/.test(t.textContent));
  const springCodes = () => [...spring().querySelectorAll("tbody tr td:first-child")].map((td) => td.textContent).sort().join();
  check(springCodes() === "SE-402,SE-404", "the record shows exactly what was saved: " + springCodes());

  w.failWith = null;
  await save(d, "Spring 2027");
  await until(() => springCodes() === "SE-402,SE-403,SE-404");
  check(text(d, "save-message") === "Saved for Spring 2027: SE-403. Already in your record for Spring 2027: SE-402, SE-404 (delete it below to change it)."
    && text(d, "save-error") === "", "Save again saves only the missing one: " + text(d, "save-message"));

  // A 403 (for example a session that lost access) stops at the first course.
  w.failWith = [403, "*"];
  await save(d, "Summer 2027");
  check(text(d, "save-message") === "" && /^Not saved: SE-402 \(Forbidden\)\. Not tried: SE-403, SE-404\./.test(text(d, "save-error")),
    "a 403 stops the save and lists what was not tried: " + text(d, "save-error"));
  check(errors.length === 0, "no page errors " + errors.join("; "));
}

console.log("2c. The backend guards the record, not the page (Eisha's review of #151)");
{
  const call = (who, method, path, body) => fetch(API + "/api/gpa" + path, {
    method, headers: { Authorization: "Bearer " + who.token, "Content-Type": "application/json", Accept: "application/json" },
    body: body && JSON.stringify(body) });
  const mine = await (await call(student, "GET", "/records")).json();
  const other = await login("cs-9255101");
  const theirs = await (await call(other, "GET", "/records")).json();
  check(Array.isArray(theirs) && theirs.length === 0, "another student sees none of this student's courses");
  check((await call(other, "DELETE", "/records/" + mine[0].id)).status === 404, "another student deleting one of them gets 404 (ids don't leak)");
  check((await (await call(student, "GET", "/records")).json()).length === mine.length, "the course is still there");
  for (const id of ["tr-100201", "hod-100301", "crd-100302"]) {
    const staff = await login(id);
    check((await call(staff, "GET", "/records")).status === 403 && (await call(staff, "POST", "/records",
      { term: "Fall 2025", course_code: "X-1", credit_hours: 3, grade: "A" })).status === 403, id + ": 403 (staff have no Archive access)");
  }
  const r = await call(student, "POST", "/records", { term: "Fall 2025", course_code: "se-311", credit_hours: 3, grade: "B" });
  check(r.status === 409 && (await r.json()).detail === "This course is already saved for that term", "409 means only: the same course in the same semester");
}

console.log("3. Mock mode: the calculator only");
{
  const m = await open("gpacal.html", "se-9244330", { mock: true, wait: 1000 });
  fillRow(m.d.querySelectorAll("#course-rows tr")[0], "Anything", "", "B+", 3);
  m.d.getElementById("calculate-gpa").click();
  check($(m.d, "save-panel").hidden && $(m.d, "record-panel").hidden && text(m.d, "gpa-result") === "3.50", "no record panels; the calculator still works");
}

done();
