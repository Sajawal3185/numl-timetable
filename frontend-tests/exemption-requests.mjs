// Class change requests (they began as one-date "exemptions", hence the names):
// a teacher asks to move one of their classes to any day and time; clashes are
// the coordinator's to handle, and the teacher is told nothing about them. The
// HOD deals only with the coordinator: their Approvals has none of this and
// never says "teacher". Needs the demo seed against a fresh database (README.md):
//   Raza's 5A Mon 08:30 (R-101), 5B Mon 11:40 and Fri 08:30 (R-102)
//   Sara teaches 5A on Thu 08:30, so 5A is busy then
//   Bilal is in R-201 on Tue 08:30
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
const cardWith = (d, listId, words) => [...$(d, listId).querySelectorAll(".paper-card")].find((c) => c.textContent.includes(words));
const buttonIn = (node, label) => [...node.querySelectorAll("button")].find((b) => b.textContent === label);
async function api(method, path, who, body) {
  const r = await fetch(API + path, {
    method, headers: { Accept: "application/json", "Content-Type": "application/json", Authorization: "Bearer " + who.token },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  return { status: r.status, data: await r.json() };
}
const approvals = (who) => open("timetable/swap-approvals.html", who, { side: "timetable", wait: 2500 });

const raza = await login("tr-100201");
const sara = await login("hod-100301");
const kamran = await login("crd-100302");
const admin = await login("adm-100001");
const week = (await api("GET", "/api/timetable?limit=2000", admin)).data;
const rooms = (await api("GET", "/api/rooms?limit=500", admin)).data;
const roomId = (name) => rooms.find((r) => r.name === name).id;
const classAt = (day, start) => week.find((e) => e.teacher_id === raza.me.teacher_id && e.day_of_week === day && e.start_time.startsWith(start));
const now = async (id) => (await api("GET", "/api/timetable?limit=2000", admin)).data.find((e) => e.id === id);
const [monday, monday2, friday] = [classAt("Monday", "08:30"), classAt("Monday", "11:40"), classAt("Friday", "08:30")];
// For section 4: Friday's class sits in R-201, which Bilal uses on Tuesday 08:30.
await api("PUT", "/api/timetable/" + friday.id, admin, { room_id: roomId("R-201") });

console.log("1. The teacher's form: any day and time, no date, nothing about clashes");
{
  const { w, d, errors } = await open("timetable/teacher-exemptions.html", raza, { side: "timetable", wait: 2500 });
  await until(() => $(d, "exemptionEntry").options.length > 1);
  const page = d.querySelector(".page-head").textContent + $(d, "ttMain").textContent;
  check(!d.querySelector("input[type=date]"), "no date field, so no calendar");
  check(!/Request exemption from|choose its date/.test(page), "the two old lines are gone");
  check($(d, "exemptionEntry").options.length === 6, "only their own 5 classes are offered: " + ($(d, "exemptionEntry").options.length - 1));

  const send = async (label, day, start, end, reason) => {
    choose(d, "exemptionEntry", label);
    $(d, "exemptionDay").value = day;
    $(d, "exemptionStart").value = start;
    $(d, "exemptionEnd").value = end;
    $(d, "exemptionReason").value = reason;
    submit(w, $(d, "exemptionForm"));
    await until(() => text(d, "exemptionFormMsg") !== "Sending…");
    return text(d, "exemptionFormMsg");
  };
  check(/between 08:00 and 19:10/.test(await send("Mon 08:30", "Thursday", "07:00", "08:30", "Too early")), "before 08:00 is refused");
  check(/end time must be after/.test(await send("Mon 08:30", "Thursday", "10:00", "09:00", "Backwards")), "end before start is refused");
  check(/already at that day/.test(await send("Mon 08:30", "Monday", "08:30", "10:00", "No change")), "the same slot is refused");

  $(d, "exemptionEnd").value = "";
  $(d, "exemptionStart").value = "14:00";
  $(d, "exemptionStart").dispatchEvent(new w.Event("change"));
  check($(d, "exemptionEnd").value === "15:30", "the end follows the class's length: " + $(d, "exemptionEnd").value);

  const said = await send("Mon 08:30", "Thursday", "08:30", "10:00", "I have a lab on Monday");   // 5A is busy then
  check(/sent to the coordinator/.test(said), "a clashing time is sent: " + said);
  await until(() => cardWith(d, "exemptionList", "I have a lab"));
  check(!/clash|busy|already has/i.test($(d, "ttMain").textContent), "and the teacher is told nothing about the clash");
  check(/already have a request/.test(await send("Mon 08:30", "Friday", "14:00", "15:30", "Second try")), "one waiting request per class");
  check(/sent/.test(await send("Mon 11:40", "Wednesday", "14:00", "15:30", "Far to travel")), "a free time is sent");
  check(/sent/.test(await send("Fri 08:30", "Tuesday", "08:30", "10:00", "Friday prayers")), "a time whose room is taken is sent");
  check(errors.length === 0, "no page errors " + errors.join("; "));
}

console.log("2. The HOD's Approvals: none of these, no teachers");
{
  const { d, errors } = await approvals(sara);
  await until(() => /pending swap/.test(text(d, "apprSummary")) && !$(d, "mkReqEmpty").hidden);
  const shown = d.querySelector(".page-head").textContent + $(d, "ttMain").textContent;
  check(/0 pending swap requests/.test(shown) && /No makeup requests waiting/.test(shown), "swap and makeup requests are still there");
  check(!$(d, "exemptApprList") && !/class change|exemption/i.test(shown), "no class change card");
  check(/The coordinator asking for a makeup class/.test(shown) && !/teacher/i.test(shown), "says coordinator, never teacher");
  check(errors.length === 0, "no page errors " + errors.join("; "));
}

console.log("3. The coordinator: a busy section keeps Accept closed; Reject needs a note");
{
  const { d, errors } = await approvals(kamran);
  await until(() => cardWith(d, "exemptApprList", "I have a lab"));
  check(/3 pending class change requests/.test(text(d, "exemptApprSummary")), text(d, "exemptApprSummary"));
  let card = cardWith(d, "exemptApprList", "I have a lab");
  check(/Now: Monday 08:30–10:00/.test(card.textContent) && /Wants: Thursday 08:30–10:00/.test(card.textContent), "now and wanted times");
  check(/Clash: BSSE-5A already has SE-315/.test(card.textContent), "names the class in the way");
  check(buttonIn(card, "Accept").disabled && !card.querySelector("select"), "Accept is closed, and no room is offered");
  buttonIn(card, "Reject").click();
  check(/Write a note/.test(card.querySelector(".form-msg").textContent), "no note: refused in the page");
  card.querySelector("input").value = "Thursday 08:30 is taken, try 14:00";
  buttonIn(card, "Reject").click();
  await until(() => /Rejected\./.test(cardWith(d, "exemptApprList", "I have a lab").textContent));
  card = cardWith(d, "exemptApprList", "I have a lab");
  check(/The teacher has been told why/.test(card.textContent) && !buttonIn(card, "Accept"), "rejected");
  check((await now(monday.id)).day_of_week === "Monday", "the class has not moved");
  check(errors.length === 0, "no page errors " + errors.join("; "));
}

console.log("4. A taken room: choose a free one, then accept");
{
  const { d, errors } = await approvals(kamran);
  await until(() => cardWith(d, "exemptApprList", "Friday prayers"));
  const card = cardWith(d, "exemptApprList", "Friday prayers");
  const select = card.querySelector("select");
  check(/Room taken: R-201 is already used by/.test(card.textContent) && buttonIn(card, "Accept").disabled, "the room is named, Accept is closed");
  const offered = [...select.options].map((o) => o.textContent);
  check(offered.some((o) => /^R-102/.test(o)) && !offered.some((o) => /R-201|Lab/.test(o)), "free lecture rooms only: " + offered.join(", "));
  choose(d, select.id, "R-102");
  check(!buttonIn(card, "Accept").disabled, "a chosen room opens Accept");
  buttonIn(card, "Accept").click();
  await until(() => /^Accepted\./.test(text(d, "exemptApprMsg")));
  check(/is now on Tuesday 08:30–10:00 in R-102/.test(text(d, "exemptApprMsg")), text(d, "exemptApprMsg"));
  const e = await now(friday.id);
  check(e.day_of_week === "Tuesday" && e.start_time === "08:30:00" && e.room_id === roomId("R-102"), "the live timetable has moved");
  check(errors.length === 0, "no page errors " + errors.join("; "));
}

console.log("5. An open draft: warned first, No keeps everything, Yes moves the class");
{
  const draft = await api("POST", "/api/timetable-drafts", kamran, { department_id: kamran.me.department_id });
  check(draft.status === 201, "a draft is open: " + draft.status);
  const { w, d, errors } = await approvals(kamran);
  await until(() => cardWith(d, "exemptApprList", "Far to travel"));
  let asked = "";
  w.confirm = (m) => { asked = m; return false; };
  buttonIn(cardWith(d, "exemptApprList", "Far to travel"), "Accept").click();
  await sleep(500);
  check(/Draft #\d+ .*still open/.test(asked) && (await now(monday2.id)).day_of_week === "Monday", "asked first; No keeps it: " + asked.slice(0, 60));
  w.confirm = () => true;
  buttonIn(cardWith(d, "exemptApprList", "Far to travel"), "Accept").click();
  await until(() => /^Accepted\./.test(text(d, "exemptApprMsg")));
  const e = await now(monday2.id);
  check(e.day_of_week === "Wednesday" && e.start_time === "14:00:00", "Yes moves it");
  check(errors.length === 0, "no page errors " + errors.join("; "));
}

console.log("6. The teacher reads the answers");
{
  const { d, errors } = await open("timetable/teacher-exemptions.html", raza, { side: "timetable", wait: 2500 });
  await until(() => cardWith(d, "exemptionList", "I have a lab"));
  check(/rejected/.test(cardWith(d, "exemptionList", "I have a lab").textContent) && /Coordinator's note: Thursday 08:30 is taken, try 14:00/.test(cardWith(d, "exemptionList", "I have a lab").textContent), "rejected, with the note");
  check(/accepted/.test(cardWith(d, "exemptionList", "Friday prayers").textContent) && /Was: Friday 08:30–10:00.*Moved to: Tuesday 08:30–10:00/.test(cardWith(d, "exemptionList", "Friday prayers").textContent), "accepted, from and to");
  const notes = (await api("GET", "/api/notifications", raza)).data.map((n) => n.message);
  check(notes.some((m) => /was rejected: Thursday 08:30 is taken/.test(m)), "notified of the rejection");
  check(errors.length === 0, "no page errors " + errors.join("; "));
}

done();
