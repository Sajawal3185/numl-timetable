// Past papers, lecture slides and the review page (html/pastpapers.html,
// lecture.html, review-uploads.html): a student uploads, an admin approves or
// rejects with a reason, another student finds and downloads the paper, an
// admin's own upload is public at once, and the Archive is closed to teachers.
// Ported from #86's archive.mjs to today's rules: only admins review (#131) and
// the Archive is for students and admins only (#140). Needs the demo seed
// against a fresh database.
import { open, check, done, choose, sleep, login, API } from "./lib.mjs";

const PDF = "%PDF-1.4\n1 0 obj\n<< >>\nendobj\ntrailer\n<< >>\n%%EOF\n";

function setFile(d, id, name) {
  const input = d.getElementById(id);
  Object.defineProperty(input, "files", { configurable: true, value: [new File([PDF], name, { type: "application/pdf" })] });
}

async function until(fn, ms = 5000) {
  for (let t = 0; t < ms; t += 100) {
    if (fn()) return true;
    await sleep(100);
  }
  return fn();
}

const text = (node) => (node ? node.textContent.replace(/\s+/g, " ").trim() : "");
const button = (root, label) => [...root.querySelectorAll("button")].find((b) => b.textContent.trim() === label);
const send = (w, d) => d.getElementById("uploadForm").dispatchEvent(new w.Event("submit", { cancelable: true }));

let courseCode = "";
let courseValue = "";

console.log("1. A student uploads a past paper");
{
  const { w, d, errors } = await open("pastpapers.html", "se-9244330");
  check(d.getElementById("uDept").options.length > 1, "departments come from the API");
  check(/An admin checks every student upload/.test(text(d.getElementById("uploadNote"))), "the student is told an admin checks it");
  const accept = d.getElementById("uFile").accept;
  check(accept.includes(".docx") && !accept.includes(".doc,") && !accept.endsWith(".doc"), "no old .doc for students: " + accept);
  check(!d.getElementById("uInstructorLabel").hidden, "a student may name the instructor");

  choose(d, "uDept", "SE");
  await sleep(50);
  courseValue = choose(d, "uSubject");
  courseCode = text([...d.getElementById("uSubject").options].find((o) => o.value === courseValue)).split(/\s/)[0];
  choose(d, "uSemester", "Fall"); choose(d, "uYear", "2025"); choose(d, "uType", "Midterm");

  setFile(d, "uFile", "old.doc");
  send(w, d);
  await sleep(300);
  check(/only PDF, JPG, JPEG, PNG, DOCX files/.test(text(d.getElementById("uMsg"))), "a .doc is refused in the page: " + text(d.getElementById("uMsg")));

  setFile(d, "uFile", "midterm.pdf");
  send(w, d);
  await until(() => /sent for review|error|could not/i.test(text(d.getElementById("uMsg"))));
  check(/sent for review/.test(text(d.getElementById("uMsg"))), "upload answer: " + text(d.getElementById("uMsg")));
  await until(() => /Waiting for review/.test(text(d.getElementById("mineList"))));
  check(!d.getElementById("mine").hidden && /Waiting for review/.test(text(d.getElementById("mineList"))),
    "My uploads: " + text(d.getElementById("mineList")).slice(0, 120));
  check(errors.length === 0, "no page errors " + errors.join("; "));
}

console.log("2. An admin approves it and corrects the instructor");
{
  const { d, errors } = await open("review-uploads.html", "adm-100001");
  check(/every department/.test(text(d.getElementById("scope"))), "admin scope: " + text(d.getElementById("scope")));
  const card = [...d.querySelectorAll(".review-card")].find((c) => text(c).includes(courseCode) && text(c).includes("Fall 2025"));
  check(Boolean(card), "the paper is in the review queue (" + d.querySelectorAll(".review-card").length + " waiting)");
  const fix = card && card.querySelector(".review-instructor input");
  check(Boolean(fix) && fix.value === "", "instructor box shown, empty (the student gave none)");
  if (fix) fix.value = "Dr. Fixed Name";
  if (card) button(card, "Approve").click();
  await until(() => card && /Approved/.test(text(card)));
  check(card && /Approved/.test(text(card)), "the card says approved: " + text(card).slice(-60));
  check(errors.length === 0, "no page errors " + errors.join("; "));
}

console.log("3. Another student finds and downloads it");
{
  const { w, d, errors } = await open("pastpapers.html", "cs-9255101");
  choose(d, "fDept", "SE");
  await sleep(50);
  const subject = d.getElementById("fSubject");
  subject.value = courseValue;
  subject.dispatchEvent(new w.Event("change"));
  choose(d, "fYear", "2025"); choose(d, "fType", "Midterm");
  await until(() => d.querySelectorAll("#list .paper-card").length > 0);
  const cards = [...d.querySelectorAll("#list .paper-card")];
  check(cards.length === 1, "the paper is listed: " + (cards[0] ? text(cards[0]).slice(0, 100) : "none"));
  check(cards[0] && /Dr\. Fixed Name/.test(text(cards[0])), "with the admin's corrected instructor name");
  check(d.getElementById("mine").hidden, "no My uploads for someone who uploaded nothing");
  const download = cards[0] && button(cards[0], "Download");
  check(Boolean(download), "a Download button");
  if (download) download.click();
  await sleep(1500);
  check(errors.length === 0, "the download worked, no page errors " + errors.join("; "));
}

console.log("4. A student's lecture, rejected with a reason");
{
  const { w, d, errors } = await open("lecture.html", "se-9244330");
  check(!d.getElementById("uInstructorLabel").hidden, "the student sees the Instructor field");
  check(d.getElementById("uFile").accept === ".pdf,.pptx,.docx", "student lecture types: " + d.getElementById("uFile").accept);
  choose(d, "uDept", "Software");   // the lecture page shows full names
  await sleep(50);
  choose(d, "uSubject"); choose(d, "uYear", "2025");
  d.getElementById("uTitle").value = "Week 3 slides";
  setFile(d, "uFile", "week3.pdf");
  send(w, d);
  await sleep(300);
  check(/fill in all fields/.test(text(d.getElementById("uMsg"))), "a missing instructor is caught: " + text(d.getElementById("uMsg")));
  d.getElementById("uInstructor").value = "Dr. Ahmed Raza";
  send(w, d);
  await until(() => /sent for review|error|could not/i.test(text(d.getElementById("uMsg"))));
  check(/sent for review/.test(text(d.getElementById("uMsg"))), "upload answer: " + text(d.getElementById("uMsg")));
  check(errors.length === 0, "no page errors " + errors.join("; "));
}
{
  const { d, errors } = await open("review-uploads.html", "adm-100001");
  const card = [...d.querySelectorAll(".review-card")].find((c) => text(c).includes("Week 3 slides"));
  check(Boolean(card), "the lecture is in the review queue");
  if (card) {
    card.querySelector(".review-reason").value = "Wrong subject, please upload under SE-311.";
    button(card, "Reject").click();
  }
  await until(() => card && /Rejected/.test(text(card)));
  check(card && /Rejected/.test(text(card)), "the card says rejected");
  check(errors.length === 0, "no page errors " + errors.join("; "));
}
{
  const { d, errors } = await open("lecture.html", "se-9244330");
  await until(() => /Not approved/.test(text(d.getElementById("mineList"))));
  const mine = text(d.getElementById("mineList"));
  check(/Not approved/.test(mine) && /Wrong subject/.test(mine), "the student sees the reason: " + mine.slice(0, 140));
  check(Boolean(button(d.getElementById("mineList"), "Delete")), "a rejected upload can be deleted");
  check(errors.length === 0, "no page errors " + errors.join("; "));
}

console.log("5. An admin's own lecture is public at once");
{
  const { w, d, errors } = await open("lecture.html", "adm-100001");
  check(/published right away/.test(text(d.getElementById("uploadNote"))), "admin note: " + text(d.getElementById("uploadNote")));
  check(d.getElementById("uFile").accept.includes(".ppt,"), "admins keep .ppt: " + d.getElementById("uFile").accept);
  choose(d, "uDept", "Software");   // the lecture page shows full names
  await sleep(50);
  choose(d, "uSubject"); choose(d, "uYear", "2025");
  d.getElementById("uTitle").value = "Course outline";
  setFile(d, "uFile", "outline.pdf");
  send(w, d);
  await until(() => text(d.getElementById("uMsg")) !== "" && !/Uploading/.test(text(d.getElementById("uMsg"))));
  check(!/sent for review/.test(text(d.getElementById("uMsg"))) && /form-msg ok/.test(d.getElementById("uMsg").className),
    "no review needed: " + text(d.getElementById("uMsg")));
  check(errors.length === 0, "no page errors " + errors.join("; "));

  const student = await login("se-9244330");
  const res = await fetch(API + "/api/lecture-materials?limit=200", { headers: { Accept: "application/json", Authorization: "Bearer " + student.token } });
  const items = await res.json();
  const outline = Array.isArray(items) && items.find((m) => m.title === "Course outline");
  check(Boolean(outline) && outline.status === "approved", "students can see it straight away: " + (outline ? outline.status : res.status));
}

console.log("6. Who may use the Archive");
{
  const { d } = await open("review-uploads.html", "se-9244330");
  check(text(d.getElementById("scope")) === "" && d.querySelectorAll(".review-card").length === 0,
    "a student is sent away from the review page (no queue loaded)");

  const teacher = await login("tr-100201");
  const form = new FormData();
  form.append("course_id", courseValue);
  form.append("title", "Teacher paper");
  form.append("term", "Fall 2025");
  form.append("exam_type", "midterm");
  form.append("file", new Blob([PDF], { type: "application/pdf" }), "t.pdf");
  const res = await fetch(API + "/api/exam-papers", { method: "POST", body: form, headers: { Accept: "application/json", Authorization: "Bearer " + teacher.token } });
  check(res.status === 403, "a teacher can't upload to the Archive: " + res.status);
}

done();
