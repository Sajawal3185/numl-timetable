// Swap Requests (html/timetable/swaps.html): the "Swap with" list split into
// "No clash found" and "Would clash", clashes shown as soon as a pair is chosen
// and cleared when another is, Send off for a clashing pair, and the pairs the
// server refuses outright (same day and time, two sessions of one class) left
// out. Every verdict of the page is checked against the server's own answer.
// Needs the demo seed on a fresh database.
import { open, check, done, submit, sleep, login, API } from "./lib.mjs";

const $ = (d, id) => d.getElementById(id);

async function api(method, path, token, body) {
  const r = await fetch(API + path, { method, body: body === undefined ? undefined : JSON.stringify(body),
    headers: { Accept: "application/json", "Content-Type": "application/json", Authorization: "Bearer " + token } });
  return { status: r.status, data: await r.json().catch(() => null) };
}

async function until(fn, ms = 4000) {
  for (let t = 0; t < ms; t += 100) {
    if (fn()) return true;
    await sleep(100);
  }
  return fn();
}

const hm = (t) => String(t).slice(0, 5);
const overlaps = (e, day, start, end) => e.day_of_week === day && hm(e.start_time) < end && hm(e.end_time) > start;

const admin = await login("adm-100001");
const teacher = await login("tr-100201");   // Dr. Ahmed Raza, SE
const dept = teacher.me.department_id;

/* ---- A known scenario around one of the teacher's classes (A) ----------- */
// Two sections of the test's own, so the scenario doesn't depend on how busy the
// seeded ones are: one class each on Friday afternoon (no Saturday classes since #6), no teacher, no room.
const deptCode = (await api("GET", "/api/departments", admin.token)).data.find((x) => x.id === dept).code;
const csv = "Section,Day,Start,End,Course Code,Course Title,Teacher,Room\n" +
  "SWAP-TEST-2,Friday,18:20,19:10,ZZ-901,Swap Test One,,\n" +
  "SWAP-TEST-3,Friday,17:30,18:20,ZZ-902,Swap Test Two,,\n";
const form = new FormData();
form.append("department_code", deptCode);
form.append("dry_run", "false");
form.append("file", new File([csv], "swap-test.csv"));
const imported = await fetch(API + "/api/timetable/import", { method: "POST", body: form,
  headers: { Accept: "application/json", Authorization: "Bearer " + admin.token } });
if (imported.status !== 200) throw new Error("could not add the test sections: " + imported.status + " " + await imported.text());

const all = (await api("GET", `/api/timetable?department_id=${dept}&limit=2000`, admin.token)).data;
const sections = (await api("GET", `/api/sections?department_id=${dept}`, admin.token)).data;
const A = all.filter((e) => e.teacher_id === teacher.me.teacher_id).sort((x, y) => x.id - y.id)[0];
const [aStart, aEnd] = [hm(A.start_time), hm(A.end_time)];
// Sections other than A's with nothing at A's time: one gets the same-time class (S2), one the targets (S3).
const freeAtA = sections.filter((s) => s.id !== A.section_id &&
  !all.some((e) => e.section_id === s.id && overlaps(e, A.day_of_week, aStart, aEnd)));
const otherCourse = all.find((e) => e.course_id !== A.course_id).course_id;

async function add(body, what) {
  const r = await api("POST", "/api/timetable", admin.token, { teacher_id: null, room_id: null, ...body });
  if (r.status !== 201) throw new Error(`could not add ${what}: ${r.status} ${JSON.stringify(r.data)}`);
  return r.data;
}

console.log("0. The scenario");
check(!!A && freeAtA.length >= 2, `the teacher has a class (#${A && A.id}) and 2 sections are free at its time: ${freeAtA.length}`);
const [S2, S3] = freeAtA;
// Same day and time as A: swapping changes nothing, the server says 400.
const sameTime = await add({ section_id: S2.id, course_id: otherCourse, day_of_week: A.day_of_week, start_time: aStart, end_time: aEnd }, "a same-time class");
// A second session of A's class, Thursday 17:00: the server says 400 ("same course").
const second = await add({ section_id: A.section_id, course_id: A.course_id, day_of_week: "Thursday", start_time: "17:00", end_time: "17:50" }, "a second session");
// Also Thursday 17:00, another section: A would land where its own section has the second session.
const clashing = await add({ section_id: S3.id, course_id: otherCourse, day_of_week: "Thursday", start_time: "17:00", end_time: "17:50" }, "a clashing target");
// Friday 16:00, nobody there; S3 is free at A's time: no clash either way.
const free = await add({ section_id: S3.id, course_id: otherCourse, day_of_week: "Friday", start_time: "16:00", end_time: "16:50" }, "a clash-free target");

console.log("1. The server's verdicts (before any request is pending)");
const ask = (target) => api("POST", "/api/swap-requests", teacher.token, { entry_id: A.id, target_entry_id: target.id });
check((await ask(sameTime)).status === 400, "same day and time: 400");
check((await ask(second)).status === 400, "a second session of the same class: 400");
const refused = await ask(clashing);
check(refused.status === 409 && refused.data.detail.conflicts.some((c) => c.type === "section"),
  "the clashing target: 409 with a section clash");

console.log("2. The page");
const { w, d, errors } = await open("timetable/swaps.html", teacher, { side: "timetable", wait: 2500 });
$(d, "swapEntry").value = String(A.id);
$(d, "swapEntry").dispatchEvent(new w.Event("change"));
const target = $(d, "swapTarget");
const ids = [...target.options].map((o) => Number(o.value)).filter(Boolean);
const group = (label) => [...target.querySelectorAll(`optgroup[label="${label}"] option`)].map((o) => Number(o.value));
check(!ids.includes(sameTime.id), "the same-time class is not offered");
check(!ids.includes(second.id), "the second session of the same class is not offered");
check(!ids.includes(A.id), "the class itself is not offered");
check(group("No clash found").includes(free.id), "the clash-free target is under \"No clash found\"");
check(group("Would clash (cannot be approved)").includes(clashing.id), "the clashing target is under \"Would clash\"");
const clashOpt = [...target.options].find((o) => Number(o.value) === clashing.id);
check(/— \d+ clash/.test(clashOpt.textContent), "  and says how many: " + clashOpt.textContent);

$(d, "swapTarget").value = String(clashing.id);
$(d, "swapTarget").dispatchEvent(new w.Event("change"));
const clashMsg = $(d, "swapMsg").textContent;
check($(d, "swapSubmit").disabled, "a clashing pair: Send is off");
check(/would clash/.test(clashMsg) && /already has/.test(clashMsg), "  and the clash is in plain words: " + clashMsg.slice(0, 140));
check(!/entry \d+/.test(clashMsg), "  no entry ids");

$(d, "swapTarget").value = String(free.id);
$(d, "swapTarget").dispatchEvent(new w.Event("change"));
check($(d, "swapMsg").textContent.trim() === "", "choosing another pair clears the old clashes");
check(!$(d, "swapSubmit").disabled, "  and Send is on");
check(/moves to Friday 16:00–16:50/.test($(d, "swapPreview").textContent), "  the preview says where it goes: " + $(d, "swapPreview").textContent);

console.log("3. The clash-free pair is accepted by the server");
submit(w, $(d, "swapForm"));
await until(() => !/Checking/.test($(d, "swapMsg").textContent));
check(/Request #\d+ sent/.test($(d, "swapMsg").textContent), "sent from the page: " + $(d, "swapMsg").textContent);
const mineNow = (await api("GET", "/api/swap-requests", teacher.token)).data;
check(mineNow.some((s) => s.entry_id === A.id && s.target_entry_id === free.id && s.status === "pending"), "  and it is pending on the server");
check(errors.length === 0, "no page errors " + errors.join("; "));

done();
