// Makeup requests (web_hod.docx R37, R38, R53; answers of 18 Dec Q6, Q11): on
// Makeup Classes a teacher or the HOD asks for a slot; the coordinator approves
// or rejects it under "Makeup requests" on Approvals. Needs the demo seed against
// a fresh database: SE teacher tr-100201 "Dr. Ahmed Raza", HOD hod-100301
// "Ms. Sara Khan" (also teaches), coordinator crd-100302 "Mr. Kamran Shah".
import { open, check, done, sleep, login, submit, API } from "./lib.mjs";

const $ = (d, id) => d.getElementById(id);
const text = (d, id) => $(d, id).textContent;
async function until(fn, ms = 6000) {
  for (let t = 0; t < ms; t += 100) {
    if (fn()) return true;
    await sleep(100);
  }
  return fn();
}
const cards = (d, listId) => [...$(d, listId).querySelectorAll(".paper-card")];
const buttonIn = (node, label) => node && [...node.querySelectorAll("button")].find((b) => b.textContent === label);
const navLabels = (d) => [...d.querySelectorAll(".tt-nav-links a")].map((a) => a.textContent);
async function api(path, who) {
  const r = await fetch(API + path, { headers: { Accept: "application/json", Authorization: "Bearer " + who.token } });
  return r.json();
}

const raza = await login("tr-100201");
const sara = await login("hod-100301");
const kamran = await login("crd-100302");

/* Searches the first class on the page and asks for the first slot. */
async function ask(w, d, nth = 0) {
  await until(() => $(d, "mkClass").options.length > 1);
  $(d, "mkClass").value = $(d, "mkClass").options[1].value;
  submit(w, $(d, "mkForm"));
  await until(() => /free slot/.test(text(d, "mkMsg")));
  const slot = [...$(d, "mkResults").querySelectorAll(".tt-slot")][nth];
  check(!!slot && !!buttonIn(slot, "Request"), "a free slot with a Request button");
  buttonIn(slot, "Request").click();
  await until(() => /Sent to|error/.test(slot.querySelector(".form-msg").textContent + slot.querySelector(".form-msg").className));
  return slot.querySelector(".form-msg").textContent;
}

console.log("1. A teacher asks for a makeup class (Q11)");
{
  const { w, d, errors } = await open("timetable/makeup.html", raza, { side: "timetable", wait: 2500 });
  const said = await ask(w, d);
  check(/^Sent to the coordinator for approval \(request #\d+\)\.$/.test(said), "sent: " + said);
  await until(() => cards(d, "mkBooked").length > 0);
  const card = cards(d, "mkBooked")[0];
  check(/Waiting for the coordinator/.test(card.textContent) && !!buttonIn(card, "Cancel request"), "My makeup classes: waiting for the coordinator, can be cancelled");
  const scheduled = await api("/api/makeup?teacher_id=" + raza.me.teacher_id, raza);
  check(scheduled.length === 0, "not on any timetable yet");
  check(errors.length === 0, "no page errors " + errors.join("; "));
}

console.log("2. The coordinator approves it on Approvals (R53)");
{
  const { d, errors } = await open("timetable/swap-approvals.html", kamran, { side: "timetable", wait: 2500 });
  check(navLabels(d).includes("Approvals"), "the nav says Approvals: " + navLabels(d).join(", "));
  await until(() => cards(d, "mkReqList").length > 0);
  const card = cards(d, "mkReqList")[0];
  check(!!card && /Dr\. Ahmed Raza/.test(card.textContent) && /BSSE-5A/.test(card.textContent), "Makeup requests: Raza's");
  buttonIn(card, "Approve").click();
  await until(() => /Approved\./.test(text(d, "mkReqList")));
  check(/Approved\. The teacher and the section's students have been told\./.test(text(d, "mkReqList")), "approved");
  const scheduled = await api("/api/makeup?teacher_id=" + raza.me.teacher_id, raza);
  check(scheduled.length === 1, "on the timetable now");
  check(errors.length === 0, "no page errors " + errors.join("; "));
}

console.log("3. The HOD asks (R37); the coordinator rejects it with a note");
{
  const asHod = await open("timetable/makeup.html", sara, { side: "timetable", wait: 2500 });
  const said = await ask(asHod.w, asHod.d);
  check(/^Sent to the coordinator for approval/.test(said), "the HOD's request is sent: " + said);

  const { d } = await open("timetable/swap-approvals.html", kamran, { side: "timetable", wait: 2500 });
  await until(() => cards(d, "mkReqList").length > 0);
  const card = cards(d, "mkReqList")[0];
  check(/Ms\. Sara Khan/.test(card.textContent), "the coordinator sees the HOD's request");
  buttonIn(card, "Reject").click();
  await sleep(300);
  check(/Write a note/.test(card.textContent), "Reject needs a note first");
  card.querySelector("input").value = "Exams that week";
  buttonIn(card, "Reject").click();
  await until(() => /Rejected\./.test(text(d, "mkReqList")));
  check(/Rejected\. The teacher has been told\./.test(text(d, "mkReqList")), "rejected");

  const again = await open("timetable/makeup.html", sara, { side: "timetable", wait: 2500 });
  await until(() => cards(again.d, "mkBooked").length > 0);
  const mine = cards(again.d, "mkBooked")[0].textContent;
  check(/Rejected/.test(mine) && /Exams that week/.test(mine), "the HOD's card: rejected, with the note");
}

console.log("4. The HOD's Approvals lists no makeup request of a teacher (Q6: only the coordinator's own)");
{
  const asRaza = await open("timetable/makeup.html", raza, { side: "timetable", wait: 2500 });
  await ask(asRaza.w, asRaza.d, 1);
  const { d, errors } = await open("timetable/swap-approvals.html", sara, { side: "timetable", wait: 2500 });
  await until(() => !$(d, "mkReqEmpty").hidden || cards(d, "mkReqList").length > 0);
  check(cards(d, "mkReqList").length === 0 && !$(d, "mkReqEmpty").hidden, "none");
  check(errors.length === 0, "no page errors " + errors.join("; "));
}

console.log("5. The teacher cancels a request");
{
  const { d, errors } = await open("timetable/makeup.html", raza, { side: "timetable", wait: 2500 });
  await until(() => cards(d, "mkBooked").some((c) => buttonIn(c, "Cancel request")));
  const card = cards(d, "mkBooked").find((c) => buttonIn(c, "Cancel request"));
  buttonIn(card, "Cancel request").click();
  await until(() => /Cancelled/.test(text(d, "mkBooked")) && !cards(d, "mkBooked").some((c) => buttonIn(c, "Cancel request")));
  check(/Cancelled/.test(text(d, "mkBooked")), "cancelled");
  const left = await api("/api/makeup/requests?scope=to_decide", kamran);
  check(left.length === 0, "nothing left for the coordinator");
  check(errors.length === 0, "no page errors " + errors.join("; "));
}

done();
