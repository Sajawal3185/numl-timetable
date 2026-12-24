// Teacher exemption requests are the coordinator's to decide. The HOD deals only
// with the coordinator: their Approvals has no exemption card and never says
// "teacher". Needs the demo seed against a fresh database (README.md).
import { open, check, done, sleep, login, submit, API } from "./lib.mjs";

const $ = (d, id) => d.getElementById(id);
async function until(fn, ms = 6000) {
  for (let t = 0; t < ms; t += 100) {
    if (fn()) return true;
    await sleep(100);
  }
  return fn();
}
const cards = (d) => [...$(d, "exemptApprList").querySelectorAll(".paper-card")];
const buttonIn = (node, label) => [...node.querySelectorAll("button")].find((b) => b.textContent === label);
async function api(path, who) {
  const r = await fetch(API + path, { headers: { Accept: "application/json", Authorization: "Bearer " + who.token } });
  return r.json();
}
/* The nth date from tomorrow on that falls on this weekday. */
function dateOf(day, nth = 0) {
  const d = new Date();
  do d.setDate(d.getDate() + 1); while (d.toLocaleDateString("en-US", { weekday: "long" }) !== day);
  d.setDate(d.getDate() + 7 * nth);
  return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0")].join("-");
}
/* Fills in and sends the form on Exemption Requests. */
async function ask(who, nth, reason) {
  const { w, d, errors } = await open("timetable/teacher-exemptions.html", who, { side: "timetable", wait: 2500 });
  await until(() => $(d, "exemptionEntry").options.length > 1);
  const option = $(d, "exemptionEntry").options[1];
  const entries = await api("/api/timetable?limit=2000", who);
  $(d, "exemptionEntry").value = option.value;
  $(d, "exemptionDate").value = dateOf(entries.find((e) => e.id === Number(option.value)).day_of_week, nth);
  $(d, "exemptionReason").value = reason;
  submit(w, $(d, "exemptionForm"));
  await until(() => $(d, "exemptionList").textContent.includes(reason));
  check($(d, "exemptionList").textContent.includes(reason), "sent and listed: " + reason);
  check(errors.length === 0, "no page errors " + errors.join("; "));
}
async function decide(d, reason, label, expected) {
  const card = cards(d).find((c) => c.textContent.includes(reason));
  check(!!card, "listed: " + reason);
  buttonIn(card, label).click();
  await until(() => cards(d).some((c) => c.textContent.includes(expected)));
  check(cards(d).some((c) => c.textContent.includes(reason) && c.textContent.includes(expected)), label + " works");
}

const raza = await login("tr-100201");
const sara = await login("hod-100301");
const kamran = await login("crd-100302");

console.log("1. A teacher asks for two exemptions");
await ask(raza, 0, "Conference trip");
await ask(raza, 1, "Family event");

console.log("2. The HOD's Approvals: no exemption card, no teachers");
{
  const { d, errors } = await open("timetable/swap-approvals.html", sara, { side: "timetable", wait: 2500 });
  await until(() => /pending swap/.test($(d, "apprSummary").textContent) && !$(d, "mkReqEmpty").hidden);
  const shown = d.querySelector(".page-head").textContent + $(d, "ttMain").textContent;
  check(/0 pending swap requests/.test(shown) && /No makeup requests waiting/.test(shown), "swap and makeup requests are still there");
  check(!$(d, "exemptApprList") && !/exemption/i.test(shown), "no exemption card");
  check(/The coordinator asking for a makeup class/.test(shown) && !/teacher/i.test(shown), "says coordinator, never teacher");
  check(errors.length === 0, "no page errors " + errors.join("; "));
}

console.log("3. The coordinator approves one and rejects one");
{
  const { d, errors } = await open("timetable/swap-approvals.html", kamran, { side: "timetable", wait: 2500 });
  await until(() => cards(d).length === 2);
  check(/Teachers asking for a makeup class/.test($(d, "ttMain").textContent), "still says teacher");
  await decide(d, "Conference trip", "Approve", "Exemption request approved");
  await decide(d, "Family event", "Reject", "Exemption request rejected");
  check(errors.length === 0, "no page errors " + errors.join("; "));
}

done();
