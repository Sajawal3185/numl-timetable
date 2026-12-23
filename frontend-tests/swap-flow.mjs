// The swap flow of web_hod.docx (R33-R36, R40, R52; answers of 18 Dec Q4, Q6):
// a teacher asks, the other class's teacher accepts or declines on Swap
// Requests ("Requests to you"), then the coordinator approves on Swap Approvals.
// The HOD requests and answers like any teacher. Needs the demo seed against a
// fresh database: SE teacher tr-100201 "Dr. Ahmed Raza", HOD hod-100301 "Ms. Sara
// Khan" (also teaches), coordinator crd-100302 "Mr. Kamran Shah" (no classes).
//   free swap: Raza's 5A Wed 10:00 SE-311  <->  Sara's 5B Wed 08:30 SE-315
//   free swap: Sara's 5A Thu 08:30 SE-315  <->  Raza's 5B Mon 11:40 SE-311
import { open, check, done, sleep, login, API } from "./lib.mjs";

const $ = (d, id) => d.getElementById(id);
const text = (d, id) => $(d, id).textContent;
async function until(fn, ms = 5000) {
  for (let t = 0; t < ms; t += 100) {
    if (fn()) return true;
    await sleep(100);
  }
  return fn();
}
const cards = (d, listId) => [...$(d, listId).querySelectorAll(".paper-card")];
const buttonIn = (node, label) => node && [...node.querySelectorAll("button")].find((b) => b.textContent === label);
const navLabels = (d) => [...d.querySelectorAll(".tt-nav-links a")].map((a) => a.textContent);
const optionLike = (select, re) => [...select.options].find((o) => re.test(o.textContent));

async function api(method, path, who, body) {
  const r = await fetch(API + path, {
    method, headers: { Accept: "application/json", "Content-Type": "application/json", Authorization: "Bearer " + who.token },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  return { status: r.status, data: await r.json() };
}

const raza = await login("tr-100201");
const sara = await login("hod-100301");
const kamran = await login("crd-100302");

/* Picks "your class" and "swap with" by their labels and sends the form. */
async function ask(d, w, mine, theirs) {
  await until(() => $(d, "swapEntry").options.length > 1);
  const a = optionLike($(d, "swapEntry"), mine);
  check(!!a, "your class is offered: " + mine);
  $(d, "swapEntry").value = a.value;
  $(d, "swapEntry").dispatchEvent(new w.Event("change"));
  const b = optionLike($(d, "swapTarget"), theirs);
  check(!!b, "the other class is offered: " + theirs);
  $(d, "swapTarget").value = b.value;
  $(d, "swapTarget").dispatchEvent(new w.Event("change"));
  $(d, "swapForm").dispatchEvent(new w.Event("submit", { cancelable: true }));
  await until(() => /sent/.test(text(d, "swapMsg")) || /error/.test($(d, "swapMsg").className));
}

let first;
console.log("1. A teacher asks; the card says who must accept");
{
  const { w, d, errors } = await open("timetable/swaps.html", raza, { side: "timetable", wait: 2000 });
  await ask(d, w, /^Wed 10:00.*SE-311/, /^Wed 08:30.*SE-315/);
  check(/Request #\d+ sent\. It waits for Ms\. Sara Khan to accept\./.test(text(d, "swapMsg")), "sent: " + text(d, "swapMsg"));
  await until(() => cards(d, "swapList").length > 0);
  check(/Waiting for Ms\. Sara Khan to accept/.test(cards(d, "swapList")[0].textContent), "My requests: waiting for the other teacher");
  first = (await api("GET", "/api/swap-requests?scope=mine", raza)).data[0];
  check(first && first.stage === "awaiting_teacher", "the API agrees: " + (first && first.stage));
  check(errors.length === 0, "no page errors " + errors.join("; "));
}

console.log("2. The coordinator sees it but can't approve before the other teacher accepts (R35, Q4c)");
{
  const { d, errors } = await open("timetable/swap-approvals.html", kamran, { side: "timetable", wait: 2000 });
  await until(() => cards(d, "apprList").length > 0);
  const card = cards(d, "apprList")[0];
  check(/Waiting for Ms\. Sara Khan to accept/.test(card.textContent), "the card says what it waits for");
  check(buttonIn(card, "Approve").disabled && !buttonIn(card, "Reject").disabled, "Approve closed, Reject open (Q4c)");
  check(errors.length === 0, "no page errors " + errors.join("; "));
}

console.log("3. The HOD: Swap Requests in the nav (R40), the request under Requests to you (R52), accepts");
{
  const { d, errors } = await open("timetable/swaps.html", sara, { side: "timetable", wait: 2000 });
  check(!$(d, "ttMain").hidden && navLabels(d).includes("Swap Requests"), "the HOD opens Swap Requests");
  await until(() => cards(d, "swapToMeList").length > 0);
  const card = cards(d, "swapToMeList")[0];
  check(!!card && /Dr\. Ahmed Raza/.test(card.textContent) && /Wed 10:00/.test(card.textContent), "Requests to you: Raza's request");
  buttonIn(card, "Accept").click();
  await until(() => /Accepted\./.test(cards(d, "swapToMeList")[0].textContent));
  check(/Accepted\. It now waits for the coordinator's approval\./.test(cards(d, "swapToMeList")[0].textContent), "accepted");
  check(!buttonIn(cards(d, "swapToMeList")[0], "Accept"), "and nothing more to answer");
  check(errors.length === 0, "no page errors " + errors.join("; "));
}

console.log("4. The HOD's Swap Approvals: none of these (Q6: only swaps the coordinator is part of)");
{
  const { d, errors } = await open("timetable/swap-approvals.html", sara, { side: "timetable", wait: 2000 });
  await until(() => !/Loading/.test(text(d, "apprSummary")));
  check(cards(d, "apprList").length === 0 && !$(d, "apprEmpty").hidden, "no cards");
  check(/the coordinator is part of/.test(text(d, "apprSummary")), "the summary says which ones a HOD decides: " + text(d, "apprSummary"));
  check(errors.length === 0, "no page errors " + errors.join("; "));
}

console.log("5. The coordinator approves");
{
  const { d, errors } = await open("timetable/swap-approvals.html", kamran, { side: "timetable", wait: 2000 });
  await until(() => cards(d, "apprList").length > 0);
  const card = cards(d, "apprList")[0];
  check(/Accepted by Ms\. Sara Khan/.test(card.textContent) && !buttonIn(card, "Approve").disabled, "accepted: Approve opens");
  buttonIn(card, "Approve").click();
  await until(() => /Approved\./.test(text(d, "apprList")));
  check(/Approved\. Both classes now have their new times\./.test(text(d, "apprList")), "approved");
  const after = (await api("GET", "/api/swap-requests?scope=mine", raza)).data.find((s) => s.id === first.id);
  check(after.status === "approved", "stored approved");
  check(errors.length === 0, "no page errors " + errors.join("; "));
}

console.log("6. The HOD asks (R33); the teacher declines with a note (Q4b)");
{
  const asHod = await open("timetable/swaps.html", sara, { side: "timetable", wait: 2000 });
  await ask(asHod.d, asHod.w, /^Thu 08:30.*SE-315/, /^Mon 11:40.*SE-311/);
  check(/It waits for Dr\. Ahmed Raza to accept\./.test(text(asHod.d, "swapMsg")), "the HOD's request is sent: " + text(asHod.d, "swapMsg"));

  const { d, errors } = await open("timetable/swaps.html", raza, { side: "timetable", wait: 2000 });
  await until(() => cards(d, "swapToMeList").length > 0);
  const card = cards(d, "swapToMeList")[0];
  check(/Ms\. Sara Khan/.test(card.textContent), "Raza sees the HOD's request");
  card.querySelector("input").value = "I teach a lab then";
  buttonIn(card, "Decline").click();
  await until(() => /Declined\./.test(cards(d, "swapToMeList")[0].textContent));
  check(/Declined\. Ms\. Sara Khan has been told\./.test(cards(d, "swapToMeList")[0].textContent), "declined");
  check(errors.length === 0, "no page errors " + errors.join("; "));

  const again = await open("timetable/swaps.html", sara, { side: "timetable", wait: 2000 });
  await until(() => cards(again.d, "swapList").length > 0);
  const mine = cards(again.d, "swapList")[0].textContent;
  check(/Declined by Dr\. Ahmed Raza/.test(mine) && /I teach a lab then/.test(mine), "the HOD's card: declined, with the note");
}

console.log("7. Who has the pages");
{
  const coord = await open("timetable/swaps.html", kamran, { side: "timetable", wait: 2000 });
  check(!coord.d.getElementById("ttMain").hidden && navLabels(coord.d).includes("Swap Requests"), "the coordinator opens Swap Requests (Q6)");
  check(/not linked to a teacher record/.test(coord.d.getElementById("swapMsg").textContent), "no teacher record: said, no crash");
  check(coord.errors.length === 0, "no page errors " + coord.errors.join("; "));
  const adm = await open("timetable/swaps.html", "adm-100001", { side: "timetable", wait: 1500 });
  check(adm.d.getElementById("ttMain").hidden && !navLabels(adm.d).includes("Swap Requests"), "an admin has no Swap Requests page");
}

done();
