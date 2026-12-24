// Exemption requests: a teacher's goes to the coordinator, never to the HOD; the
// coordinator's own goes to the HOD, whose Approve and Reject buttons work.
// Needs the demo seed against a fresh database, and an admin (README.md): the
// demo coordinator teaches no class, so the admin links them to Mr. Bilal Ahmed's
// teacher record, which has classes and no login.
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
async function api(path, who, method = "GET", body) {
  const r = await fetch(API + path, { method, body: body && JSON.stringify(body),
    headers: { Accept: "application/json", "Content-Type": "application/json", Authorization: "Bearer " + who.token } });
  const json = await r.json();
  if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${JSON.stringify(json)}`);
  return json;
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
const approvals = async (who) => {
  const page = await open("timetable/swap-approvals.html", who, { side: "timetable", wait: 2500 });
  await until(() => /pending exemption/.test($(page.d, "exemptApprSummary").textContent));
  return page;
};
async function decide(d, reason, label, expected) {
  const card = cards(d).find((c) => c.textContent.includes(reason));
  check(!!card, "listed: " + reason);
  buttonIn(card, label).click();
  await until(() => cards(d).some((c) => c.textContent.includes(expected)));
  check(cards(d).some((c) => c.textContent.includes(reason) && c.textContent.includes(expected)), label + " works");
}

const raza = await login("tr-100201");
const sara = await login("hod-100301");
const admin = await login(process.env.ADMIN_EMAIL || "test.admin@gmail.com");
let kamran = await login("crd-100302");

console.log("Setup: the coordinator teaches Mr. Bilal Ahmed's classes");
{
  const bilal = (await api("/api/teachers", admin)).find((t) => t.name === "Mr. Bilal Ahmed");
  await api("/api/admin/users/" + kamran.me.id, admin, "PUT", { teacher_id: bilal.id });
  kamran = await login("crd-100302");
  check(kamran.me.teacher_id === bilal.id, "linked");
}

console.log("1. A teacher asks: the HOD does not get it, the coordinator approves it");
{
  await ask(raza, 0, "Conference trip");
  const hod = await approvals(sara);
  check(cards(hod.d).length === 0 && !$(hod.d, "exemptApprEmpty").hidden, "the HOD's Approvals lists none");
  const { d, errors } = await approvals(kamran);
  check(/Teachers asking for a makeup class/.test($(d, "ttMain").textContent) && /Teacher: Dr\. Ahmed Raza/.test($(d, "ttMain").textContent), "the coordinator's Approvals still says teacher");
  await decide(d, "Conference trip", "Approve", "Exemption request approved");
  check(errors.length === 0, "no page errors " + errors.join("; "));
}

console.log("2. The coordinator asks: the HOD approves one and rejects one");
{
  await ask(kamran, 0, "Family event");
  await ask(kamran, 1, "Training day");
  const own = await approvals(kamran);
  check(!/Family event|Training day/.test($(own.d, "exemptApprList").textContent), "not the coordinator's own to decide");
  const { d, errors } = await approvals(sara);
  const shown = () => d.querySelector(".page-head").textContent + $(d, "ttMain").textContent;
  check(!/teacher/i.test(shown()) && /Coordinator: Mr\. Bilal Ahmed/.test(shown()), "the HOD's Approvals says coordinator, never teacher");
  check(/2 pending exemption requests from the coordinator/.test($(d, "exemptApprSummary").textContent), $(d, "exemptApprSummary").textContent);
  await decide(d, "Family event", "Approve", "Exemption request approved");
  await decide(d, "Training day", "Reject", "Exemption request rejected");
  check(!/teacher/i.test(shown()), "still no teacher after deciding");
  check(errors.length === 0, "no page errors " + errors.join("; "));
}

done();
