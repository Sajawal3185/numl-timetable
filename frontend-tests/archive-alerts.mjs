// The Archive's notification bell (js/bell.js): an admin is told an upload
// waits for review, a student that theirs was approved; on the dashboards'
// own header and in the other pages' nav bar; mark one read, mark all read;
// no bell in mock mode. Needs the demo seed against a fresh database.
import { open, check, done, sleep, login, API } from "./lib.mjs";
// Section 2d waits 16 s for one poll.

const PDF = "%PDF-1.4\n1 0 obj\n<< >>\nendobj\ntrailer\n<< >>\n%%EOF\n";

async function until(fn, ms = 4000) {
  for (let t = 0; t < ms; t += 100) {
    if (fn()) return true;
    await sleep(100);
  }
  return fn();
}

const get = async (path, token) => (await fetch(API + path, { headers: { Accept: "application/json", Authorization: "Bearer " + token } })).json();
const unread = async (token) => (await get("/api/notifications/unread-count", token)).count;
const bell = (d) => d.querySelector(".numl-bell");
const badge = (d) => d.querySelector(".numl-bell-badge");
const notes = (d) => [...d.querySelectorAll(".numl-note")];

const student = await login("se-9244330");
const admin = await login("adm-100001");
const course = (await get("/api/courses?limit=1", student.token))[0];

// A student's upload: the admins are told it waits for review.
const form = new FormData();
form.append("course_id", String(course.id));
form.append("title", "Bell test paper");
form.append("term", "Fall 2025");
form.append("exam_type", "midterm");
form.append("file", new Blob([PDF], { type: "application/pdf" }), "paper.pdf");
const up = await fetch(API + "/api/exam-papers", { method: "POST", body: form, headers: { Accept: "application/json", Authorization: "Bearer " + student.token } });
const paper = await up.json();
check(up.status === 201 && paper.status === "pending", "a student's paper waits for review: " + up.status);

console.log("1. An admin's bell on the admin dashboard");
{
  check(await unread(admin.token) >= 1, "the admin has an unread notification");
  const { w, d, errors } = await open("admin-dashboard.html", admin, { wait: 1500 });
  await until(() => badge(d) && !badge(d).hidden);
  check(!!bell(d) && !!d.querySelector(".dash-bar #numlBellSlot .numl-bell"), "the bell sits in the dashboard header");
  check(!badge(d).hidden && Number(badge(d).textContent) >= 1, "badge: " + (badge(d) && badge(d).textContent));
  check(/unread/.test(bell(d).getAttribute("aria-label")), "the button says how many are unread: " + bell(d).getAttribute("aria-label"));

  bell(d).click();
  await until(() => notes(d).length > 0);
  const note = notes(d).find((n) => /Bell test paper/.test(n.textContent));
  check(!!note && /Upload to review/.test(note.textContent), "the list names the kind: " + (note && note.textContent.slice(0, 90)));
  check(!!note && [...note.querySelectorAll("a")].some((a) => a.getAttribute("href") === "review-uploads.html"), "it links to the review page");
  check(bell(d).getAttribute("aria-controls") === "numlBellPanel" && !bell(d).hasAttribute("aria-haspopup"),
    "a disclosure button: aria-controls, no aria-haspopup");
  check(!!d.documentElement.style.getPropertyValue("--numl-bell-top"), "the phone layout gets the list's top from the bell");
  [...d.querySelectorAll(".numl-bell-head button")][0].focus();
  d.dispatchEvent(new w.KeyboardEvent("keydown", { key: "Escape" }));
  check(d.querySelector(".numl-bell-panel").hidden, "Escape closes the list");
  check(d.activeElement === bell(d), "and puts focus back on the bell");

  bell(d).click();
  await until(() => notes(d).length > 0);
  [...d.querySelectorAll(".numl-bell-head button")].find((b) => b.textContent === "Mark all read").click();
  await until(() => badge(d).hidden);
  check(badge(d).hidden && await unread(admin.token) === 0, "Mark all read clears the badge and the server");
  check(errors.length === 0, "no page errors " + errors.join("; "));
}

// The admin approves it: the student is told.
const ok = await fetch(API + "/api/exam-papers/" + paper.id + "/approve", { method: "POST", headers: { Accept: "application/json", Authorization: "Bearer " + admin.token } });
check(ok.status === 200, "approved");

console.log("2. A student's bell on the dashboard");
{
  const { w, d, errors } = await open("dashboard.html", student, { wait: 1500 });
  await until(() => badge(d) && !badge(d).hidden);
  check(!badge(d).hidden && badge(d).textContent === "1", "badge 1: " + (badge(d) && badge(d).textContent));
  bell(d).click();
  await until(() => notes(d).length > 0);
  const note = notes(d)[0];
  check(/Your upload is public/.test(note.textContent) && /Bell test paper/.test(note.textContent) && note.classList.contains("unread"),
    "the approval, unread: " + note.textContent.slice(0, 100));
  check(![...note.querySelectorAll("a")].some((a) => a.getAttribute("href") === "review-uploads.html"), "no review link for a student");
  check([...note.querySelectorAll("a")].some((a) => a.getAttribute("href") === "pastpapers.html" && a.textContent === "Open Past Papers"),
    "an approved paper links to Past Papers");
  // "Mark as read" and the link are two elements with a space between (9e8338f), not run together.
  const read = [...note.querySelectorAll("button")].find((b) => b.textContent === "Mark as read");
  check(read && read.nextSibling && read.nextSibling.nodeType === 3 && read.nextSibling.textContent === " " &&
    read.nextSibling.nextSibling.tagName === "A", "Mark as read, a space, then the link");
  [...note.querySelectorAll("button")].find((b) => b.textContent === "Mark as read").click();
  await until(() => badge(d).hidden);
  check(badge(d).hidden && await unread(student.token) === 0, "Mark as read clears it");
  await until(() => notes(d).length > 0 && !notes(d)[0].classList.contains("unread"));
  check(!notes(d)[0].classList.contains("unread"), "the list shows it as read");
  w.document.body.click();
  check(d.querySelector(".numl-bell-panel").hidden, "a click elsewhere closes the list");
  check(errors.length === 0, "no page errors " + errors.join("; "));
}

console.log("2b. A makeup class for the student's section");
{
  const post = (path, body) => fetch(API + path, { method: "POST", body: JSON.stringify(body),
    headers: { Accept: "application/json", "Content-Type": "application/json", Authorization: "Bearer " + admin.token } });
  const entry = (await get("/api/timetable?section_id=" + student.me.section_id, admin.token)).find((e) => e.teacher_id);
  const want = { section_id: entry.section_id, teacher_id: entry.teacher_id, course_id: entry.course_id, duration_minutes: 60 };
  const slots = await (await post("/api/makeup/find-slots", want)).json();
  const s = Array.isArray(slots) ? slots[0] : null;
  const booked = s && await post("/api/makeup", { ...want, room_id: s.recommended_room.room_id, day_of_week: s.day_of_week,
    start_time: s.start_time, end_time: s.end_time, reason: "Bell test" });
  check(!!booked && booked.status === 201, "a makeup class booked for the section: " + (booked ? booked.status : JSON.stringify(slots).slice(0, 120)));

  const { d } = await open("dashboard.html", student, { wait: 1500 });
  await until(() => badge(d) && !badge(d).hidden);
  bell(d).click();
  await until(() => notes(d).length > 0);
  const note = notes(d).find((n) => /Makeup class/.test(n.textContent));
  check(!!note && [...note.querySelectorAll("a")].some((a) => a.getAttribute("href") === "my-timetable.html"),
    "a makeup alert links to My Timetable: " + (note && note.textContent.slice(0, 90)));
}

console.log("2c. A swap request for the student's section");
{
  const teacher = await login("tr-100201");
  const mine = await get("/api/timetable?teacher_id=" + teacher.me.teacher_id + "&limit=2000", teacher.token);
  const entry = mine.find((e) => e.section_id === student.me.section_id);
  const other = (await get("/api/timetable?section_id=" + student.me.section_id + "&limit=2000", teacher.token)).find((e) => e.id !== entry.id);
  const asked = await fetch(API + "/api/swap-requests", { method: "POST",
    body: JSON.stringify({ entry_id: entry.id, target_entry_id: other.id, reason: "Bell test" }),
    headers: { Accept: "application/json", "Content-Type": "application/json", Authorization: "Bearer " + teacher.token } });
  check(asked.status === 201, "a swap request for the section: " + asked.status);

  const { d } = await open("dashboard.html", student, { wait: 1500 });
  await until(() => badge(d) && !badge(d).hidden);
  bell(d).click();
  await until(() => notes(d).length > 0);
  const note = notes(d).find((n) => /Class swap requested/.test(n.textContent));
  check(!!note && [...note.querySelectorAll("a")].some((a) => a.getAttribute("href") === "my-timetable.html"),
    "a swap alert links to My Timetable: " + (note && note.textContent.slice(0, 90)));
}

console.log("2d. Errors, polling and logout");
{
  // Count the requests, and fail the ones a test asks to fail.
  const failing = new Set();
  let counts = 0;
  const { w, d } = await open("dashboard.html", student, { wait: 1500, setup: (win) => {
    const real = win.fetch;
    win.fetch = (u, o) => {
      const url = String(u);
      if (url.endsWith("/unread-count")) counts++;
      for (const [part, status] of failing) {
        if (url.includes(part)) return Promise.resolve(new Response(JSON.stringify({ detail: "Test failure " + status }), { status, headers: { "Content-Type": "application/json" } }));
      }
      return real(u, o);
    };
  } });
  await until(() => !!bell(d));

  // A failed "Mark all read", twice: one error line, not two.
  bell(d).click();
  await until(() => !!d.querySelector(".numl-bell-head"));
  failing.add(["/read-all", 500]);
  const all = () => [...d.querySelectorAll(".numl-bell-head button")].find((b) => b.textContent === "Mark all read");
  all().disabled = false; all().click(); await sleep(300); all().click(); await sleep(300);
  check(d.querySelectorAll(".numl-bell-panel .numl-error").length === 1, "a repeated failure shows one error line");
  failing.clear();

  // The tab is hidden: no request.
  const before = counts;
  Object.defineProperty(d, "hidden", { value: true, configurable: true });
  await w.NUMLBell.refreshCount();
  check(counts === before, "no request while the tab is hidden");
  Object.defineProperty(d, "hidden", { value: false, configurable: true });

  // The timer asks again after 15 s.
  const start = counts;
  await sleep(16000);
  check(counts > start, "it asks again after 15 seconds: " + (counts - start) + " request(s)");

  // A failure shows on the bell itself, not only on hover.
  failing.add(["/unread-count", 503]);
  await w.NUMLBell.refreshCount();
  check(!d.querySelector(".numl-bell-warn").hidden && /could not check notifications/.test(bell(d).getAttribute("aria-label")),
    "a failed check: a dot on the bell and words in its label");
  failing.clear();
  await w.NUMLBell.refreshCount();
  check(d.querySelector(".numl-bell-warn").hidden && !/could not/.test(bell(d).getAttribute("aria-label")), "the next good check clears it");

  // Logout stops the polling.
  let stopped = false;
  const stopFn = w.NUMLBell.stop;
  w.NUMLBell.stop = () => { stopped = true; stopFn(); };
  w.NUML.logout();
  check(stopped, "logout stops the bell");
}

console.log("3. The other pages: the bell in the nav bar");
{
  for (const [page, who] of [["pastpapers.html", student], ["lecture.html", student], ["my-timetable.html", student],
    ["gpacal.html", student], ["tools-resources.html", student], ["review-uploads.html", admin]]) {
    const { d, errors } = await open(page, who, { wait: 1500 });
    await until(() => !!bell(d));
    const slot = d.querySelector(".numl-nav #numlBellSlot");
    check(!!slot && slot.nextElementSibling && slot.nextElementSibling.classList.contains("who") && !!bell(d), page + ": before the name");
    check(errors.length === 0, page + ": no page errors " + errors.join("; "));
  }

  // Phones (Amna's review of #142): jsdom has no layout, so this checks the rule
  // and the measurement; the 360 px look itself is the screenshot on the PR.
  const { d } = await open("pastpapers.html", student, { wait: 1500 });
  await until(() => !!bell(d));
  const css = [...d.querySelectorAll("style")].map((s) => s.textContent).join("");
  check(/@media \(max-width:480px\)\{\s*\.numl-bell-panel\{position:fixed;left:8px;right:8px/.test(css),
    "at 480 px and narrower the list is fixed to both screen edges");
  // Eisha's review of #142: the phone rule must come after the general panel rule,
  // or the general one (same specificity) puts back position:absolute and right:0.
  check(css.indexOf("@media (max-width:480px)") > css.indexOf(".numl-bell-panel{position:absolute"),
    "the phone rule comes after the general panel rule, so it wins");
  bell(d).click();
  check(/^\d+px$/.test(d.documentElement.style.getPropertyValue("--numl-bell-top")), "opening it measures where the bell ends (--numl-bell-top)");
}

console.log("4. Mock mode: no bell");
{
  const { d } = await open("dashboard.html", "se-9244330", { mock: true, wait: 800 });
  check(!bell(d) && !!d.getElementById("numlBellSlot"), "the slot stays empty");
}

done();
