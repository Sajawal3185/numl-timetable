// My Timetable (html/my-timetable.html): a student's week inside the Archive,
// with the Archive login (no second login). Needs the demo seed. The makeup
// checks run with WITH_MAKEUPS=1, after adding the three makeups of README.md
// (today, last week and in three weeks, all for section 1).
import { API, open, check, done, login } from "./lib.mjs";

// Depends on the demo seed (DemoSeed): BSSE-5A has 7 weekly classes, and the
// roster student se-9244330 is in it. A change to the seed changes the counts checked here.
const $ = (d, id) => d.getElementById(id);
const withMakeups = Boolean(process.env.WITH_MAKEUPS);
const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const todayName = DAYS[(new Date().getDay() + 6) % 7];

console.log("1. A student sees their section's week, with the Archive login only");
{
  const { d, errors } = await open("my-timetable.html", "se-9244330", { wait: 2500 });
  const summary = $(d, "ttSummary").textContent;
  check(/^BSSE-5A: 7 weekly classes/.test(summary), "summary names the section and counts the classes: " + summary);
  if (!withMakeups) console.log("  (makeup checks skipped: set WITH_MAKEUPS=1, see README.md)");

  const cards = [...d.querySelectorAll("#ttWeek .tt-class")];
  const weekly = cards.filter((c) => !c.classList.contains("makeup"));
  check(weekly.length === 7, "7 weekly class cards: " + weekly.length);
  check(!cards.some((c) => /Course #|Room #|Teacher #/.test(c.textContent)), "course, room and teacher names resolved");
  check(cards.every((c) => /\d\d:\d\d – \d\d:\d\d/.test(c.querySelector(".tt-time").textContent)), "times shown as HH:MM – HH:MM");

  const days = [...d.querySelectorAll("#ttWeek .tt-day h2")].map((h) => h.textContent.replace(" (today)", ""));
  check(days.slice(0, 5).join() === DAYS.slice(0, 5).join(), "Monday to Friday, in order: " + days.join(", "));
  if (!withMakeups) {   // BSSE-5A has no weekend classes
    check(days.includes("Saturday") === (todayName === "Saturday") && days.includes("Sunday") === (todayName === "Sunday"),
      "Saturday and Sunday only when one is today: " + days.join(", "));
  }
  const todayCol = d.querySelector("#ttWeek .tt-day.today");
  check(todayCol && todayCol.getAttribute("aria-label") === todayName, "today's column is marked: " + todayName);

  // The Today box holds exactly today's weekly classes (as cards), or says there are none.
  const todaysWeekly = todayCol ? todayCol.querySelectorAll(".tt-class:not(.makeup)").length : -1;
  const boxWeekly = d.querySelectorAll("#ttTodayList .tt-class:not(.makeup)").length;
  check(!$(d, "ttToday").hidden && boxWeekly === todaysWeekly &&
    (todaysWeekly > 0 || /No classes today/.test($(d, "ttTodayList").textContent)),
    "the Today box has today's " + todaysWeekly + " class card(s)");

  const week = $(d, "ttWeek");
  check(week.getAttribute("tabindex") === "0" && week.getAttribute("role") === "region" && !!week.getAttribute("aria-label"),
    "the sideways-scrolling week is focusable, with a label");

  if (withMakeups) {
    const makeups = cards.filter((c) => c.classList.contains("makeup"));
    check(makeups.length === 1 && /Makeup for the cancelled class/.test(makeups[0].textContent),
      "this week's makeup in the grid; last week's and the one in three weeks are not");
    check(/and 1 makeup class this week; 1 later\.$/.test(summary), "summary counts them: " + summary);
    check(d.querySelectorAll("#ttTodayList .tt-class.makeup").length === 1, "today's makeup is in the Today box");
    const upcoming = [...d.querySelectorAll("#ttUpcomingList .tt-class")];
    check(!$(d, "ttUpcoming").hidden && upcoming.length === 1 && /Makeup in three weeks/.test(upcoming[0].textContent),
      "the one in three weeks is under Upcoming makeups");
  } else {
    check($(d, "ttUpcoming").hidden, "no Upcoming makeups box without makeups");
  }

  const nav = [...d.querySelectorAll(".numl-nav a")];
  const active = nav.find((a) => a.classList.contains("active"));
  check(active && active.textContent === "My Timetable", "nav has My Timetable, marked active");
  check(errors.length === 0, "no page errors " + errors.join("; "));
}

console.log("1b. This week's makeups from Monday on; weekend days only when needed (Amna's review of #134)");
{
  // The makeup list is stubbed: the API refuses to book a date that has passed,
  // and these need one earlier this week and one in the week before.
  const pad = (n) => String(n).padStart(2, "0");
  const ymd = (x) => x.getFullYear() + "-" + pad(x.getMonth() + 1) + "-" + pad(x.getDate());
  const now = new Date();
  const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - ((now.getDay() + 6) % 7));
  const plus = (n) => ymd(new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + n));
  const student = await login("se-9244330");
  const entry = (await (await fetch(API + "/api/timetable", { headers: { Authorization: "Bearer " + student.token } })).json())[0];
  const makeup = (id, day, date, reason) => ({ id, course_id: entry.course_id, section_id: entry.section_id,
    teacher_id: entry.teacher_id, room_id: entry.room_id, day_of_week: day, class_date: date,
    start_time: "14:00:00", end_time: "15:00:00", reason, status: "scheduled" });
  const fake = [makeup(901, "Monday", plus(0), "Makeup on Monday"), makeup(902, "Saturday", plus(5), "Makeup on Saturday"),
    makeup(903, "Sunday", plus(-1), "Makeup last Sunday"),
    // Review of #134: no date (every Tuesday), a row whose day disagrees with its
    // date (Friday's date, saved as Wednesday), and one that isn't scheduled.
    makeup(904, "Tuesday", null, "Makeup with no date"), makeup(905, "Wednesday", plus(4), "Makeup dated Friday"),
    { ...makeup(906, "Thursday", plus(3), "Cancelled makeup"), status: "cancelled" },
    (({ status, ...m }) => m)(makeup(907, "Thursday", plus(3), "Makeup with no status"))];
  const { d, errors } = await open("my-timetable.html", student, { wait: 2500, setup(w) {
    const real = w.fetch;
    w.fetch = (u, o) => /\/api\/makeup\?/.test(String(u))
      ? Promise.resolve(new Response(JSON.stringify(fake), { status: 200, headers: { "Content-Type": "application/json" } }))
      : real(u, o);
  } });
  const col = (day) => d.querySelector(`#ttWeek .tt-day[aria-label="${day}"]`);
  check(!!col("Monday") && /Makeup on Monday/.test(col("Monday").textContent), "this week's Monday makeup is in Monday's column, even after Monday");
  check(!/Makeup last Sunday/.test(d.body.textContent), "the Sunday before this week is left out");
  check(!!col("Saturday") && /Makeup on Saturday/.test(col("Saturday").textContent), "Saturday shows when it has a class");
  check(!!col("Sunday") === (todayName === "Sunday"), "Sunday shows only when it is today");
  check(/and 4 makeup classes this week/.test($(d, "ttSummary").textContent), "summary: " + $(d, "ttSummary").textContent);
  const undated = [...col("Tuesday").querySelectorAll(".tt-class.makeup")].find((c) => /Makeup with no date/.test(c.textContent));
  check(!!undated && /Every Tuesday \(no date set\)/.test(undated.textContent), "an undated makeup is in Tuesday's column, 'Every Tuesday (no date set)'");
  const inToday = /Makeup with no date/.test($(d, "ttTodayList").textContent);
  check(inToday === (todayName === "Tuesday"), "  and in the Today box only on a Tuesday");
  check(/Makeup dated Friday/.test(col("Friday").textContent) && !/Makeup dated Friday/.test(col("Wednesday").textContent),
    "a makeup goes in its date's column, even if its day_of_week says otherwise");
  check(!/Cancelled makeup/.test(d.body.textContent), "a makeup that isn't scheduled is not shown");
  check(!/Makeup with no status/.test(d.body.textContent), "a makeup with no status is not shown either (Amna's 6 Dec review)");
  check($(d, "ttMsg").textContent === "", "all names loaded: no note");
  check(errors.length === 0, "no page errors " + errors.join("; "));
}

console.log("1c. A name list that fails is noted, not hidden (review of #134)");
{
  const { d } = await open("my-timetable.html", "se-9244330", { wait: 2500, setup(w) {
    const real = w.fetch;
    w.fetch = (u, o) => /\/api\/teachers/.test(String(u)) ? Promise.resolve(new Response("{}", { status: 500 })) : real(u, o);
  } });
  check(d.querySelectorAll(".tt-class").length > 0 && /Teacher #\d+/.test($(d, "ttWeek").textContent), "the week still shows, with teacher numbers");
  check(/Some names could not be loaded/.test($(d, "ttMsg").textContent), "  and a note says why: " + $(d, "ttMsg").textContent);
}

console.log("1d. A name list that answers 200 but isn't a list is noted too (Amna's 6 Dec review)");
{
  const { d, errors } = await open("my-timetable.html", "se-9244330", { wait: 2500, setup(w) {
    const real = w.fetch;
    w.fetch = (u, o) => /\/api\/teachers/.test(String(u))
      ? Promise.resolve(new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } })) : real(u, o);
  } });
  check(d.querySelectorAll(".tt-class").length > 0 && /Teacher #\d+/.test($(d, "ttWeek").textContent), "the week still shows, with teacher numbers");
  check(/Some names could not be loaded/.test($(d, "ttMsg").textContent), "  and the note shows: " + $(d, "ttMsg").textContent);
  check(errors.length === 0, "  no page errors " + errors.join("; "));
}

console.log("2. Another section's student sees only their own classes");
{
  const { d } = await open("my-timetable.html", "cs-9255101", { wait: 2500 });
  const summary = $(d, "ttSummary").textContent;
  check(/^BSCS-3A: /.test(summary), "BSCS-3A's week: " + summary);
  check(![...d.querySelectorAll(".tt-class.makeup")].length, "no makeups from section 1");
}

console.log("3. Staff and admins are pointed to the Timetable app, and don't get the link");
{
  const { d } = await open("my-timetable.html", "tr-100201", { wait: 1500 });
  const link = d.querySelector("#ttSummary a");
  check(/Staff and admins use the Timetable app/.test($(d, "ttSummary").textContent) && link &&
    link.getAttribute("href") === "timetable/timetable-login.html", "a teacher gets the Timetable link");
  check(!d.querySelector(".tt-class"), "no classes shown to them");

  for (const [who, role] of [["adm-100001", "admin"], ["tr-100201", "teacher"], ["hod-100301", "HOD"]]) {
    const p = await open("pastpapers.html", who, { wait: 800 });
    const labels = [...p.d.querySelectorAll(".numl-nav a")].map((x) => x.textContent);
    check(!labels.includes("My Timetable"), `no My Timetable in the ${role}'s nav: ${labels.join(", ")}`);
  }
  // The quick links read the same list (review of #134).
  const admin = await open("admin-dashboard.html", "adm-100001", { wait: 800 });
  admin.w.NUML.renderQuickLinks();
  check(!admin.d.querySelector('.numl-quick a[href="my-timetable.html"]'), "no My Timetable tile in an admin's quick links");
  const stu = await open("dashboard.html", "se-9244330", { wait: 800 });
  stu.w.NUML.renderQuickLinks();
  check(!!stu.d.querySelector('.numl-quick a[href="my-timetable.html"]'), "  a student's quick links have it");
}

console.log("3b. The server's role decides, not the saved one (Amna's review of #134)");
{
  // A teacher's session whose saved user still says "student" (say an admin changed the role).
  const { w, d } = await open("my-timetable.html", "tr-100201", { wait: 1500, setup(w) {
    const u = JSON.parse(w.localStorage.getItem("numlUser"));
    w.localStorage.setItem("numlUser", JSON.stringify({ ...u, role: "student" }));
  } });
  check(/Staff and admins use the Timetable app/.test($(d, "ttSummary").textContent) && !d.querySelector(".tt-class"),
    "the fresh role (teacher) wins: Timetable link, no classes");
  check(JSON.parse(w.localStorage.getItem("numlUser")).role === "teacher", "  and the saved user is put right");
}

console.log("4. The student dashboard links here, not to the Timetable login");
{
  const { d } = await open("dashboard.html", "se-9244330", { wait: 800 });
  const links = [...d.querySelectorAll('a[href="my-timetable.html"]')];
  check(links.length === 2 && links.every((a) => /My Timetable/.test(a.textContent)), "top menu and side menu -> My Timetable, same label");
  check(![...d.querySelectorAll("a")].some((a) => a.getAttribute("href") === "timetable/timetable-login.html"), "no Timetable login link for students");
}

console.log("5. A student can read their own section's timetable, not change it or read others'");
{
  const student = await login("se-9244330");
  const post = (path, body = {}) => fetch(API + path, {
    method: "POST",
    headers: { Authorization: "Bearer " + student.token, "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(body)
  }).then((r) => r.status);
  check(await post("/api/makeup") === 403, "POST /api/makeup -> 403");
  check(await post("/api/makeup/find-slots") === 403, "POST /api/makeup/find-slots -> 403");
  check(await post("/api/timetable/import") === 403, "POST /api/timetable/import -> 403");
  check(await post("/api/swap-requests") === 403, "POST /api/swap-requests -> 403");
  // Their own section only, on the server too (#140): another section's id is a 403.
  const other = (await login("cs-9255101")).me.section_id;
  const get = (path) => fetch(API + path, { headers: { Authorization: "Bearer " + student.token } }).then((r) => r.status);
  check(await get("/api/timetable?section_id=" + other) === 403, "another section's timetable -> 403");
  check(await get("/api/makeup?section_id=" + other) === 403, "another section's makeups -> 403");
  check(await get("/api/timetable?section_id=" + student.me.section_id) === 200, "their own -> 200");
  const teachers = await (await fetch(API + "/api/teachers", { headers: { Authorization: "Bearer " + student.token } })).json();
  check(teachers.length > 0 && teachers.every((t) => Object.keys(t).sort().join() === "department_id,id,name"),
    "/api/teachers gives a student only id, name, department_id: " + Object.keys(teachers[0] || {}).join(","));
}

console.log("6. A student changes their section (6 Dec: every student was stuck in the demo section)");
{
  const until = async (fn, ms = 4000) => {
    for (let t = 0; t < ms && !fn(); t += 100) await new Promise((r) => setTimeout(r, 100));
    return fn();
  };
  const { w, d } = await open("my-timetable.html", "cs-9255101", { wait: 2500 });
  const sel = $(d, "ttSection");
  const picked = () => sel.options[sel.selectedIndex].textContent;
  check(!$(d, "ttSectionForm").hidden && picked() === "BSCS-3A", "the picker shows, on their section: " + picked());
  check([...sel.querySelectorAll("optgroup")].map((g) => g.label).join() === "Computer Science,Software Engineering",
    "  every section, grouped by department");
  check($(d, "ttSectionSave").disabled, "  Change section is off until another section is chosen");

  const target = [...sel.options].find((o) => o.textContent === "BSSE-5B");
  sel.value = target.value;
  sel.dispatchEvent(new w.Event("change"));
  check(!$(d, "ttSectionSave").disabled, "choosing another one turns it on");
  $(d, "ttSectionForm").dispatchEvent(new w.Event("submit", { cancelable: true }));
  await until(() => /now BSSE-5B/.test($(d, "ttSectionMsg").textContent));
  check(/^Your section is now BSSE-5B\. Loading its week…$/.test($(d, "ttSectionMsg").textContent), "saved: " + $(d, "ttSectionMsg").textContent);
  const after = await login("cs-9255101");
  check(after.me.section_id === Number(target.value), "the server moved them (and /api/auth/me says so)");
  const again = await open("my-timetable.html", "cs-9255101", { wait: 2500 });
  check(/^BSSE-5B: 5 weekly classes/.test($(again.d, "ttSummary").textContent), "the page now shows BSSE-5B's week: " + $(again.d, "ttSummary").textContent);
}

console.log("6b. A refused change says so and leaves the picker usable");
{
  const { w, d, errors } = await open("my-timetable.html", "cs-9255101", { wait: 2500, setup(w) {
    const real = w.fetch;
    w.fetch = (u, o) => /\/api\/auth\/me\/section$/.test(String(u))
      ? Promise.resolve(new Response(JSON.stringify({ detail: "That section no longer exists. Reload and choose again." }),
        { status: 422, headers: { "Content-Type": "application/json" } }))
      : real(u, o);
  } });
  const sel = $(d, "ttSection");
  sel.value = [...sel.options].find((o) => o.textContent === "BSCS-3A").value;
  sel.dispatchEvent(new w.Event("change"));
  $(d, "ttSectionForm").dispatchEvent(new w.Event("submit", { cancelable: true }));
  await new Promise((r) => setTimeout(r, 800));
  check($(d, "ttSectionMsg").textContent === "Not changed: That section no longer exists. Reload and choose again.",
    "the reason shows: " + $(d, "ttSectionMsg").textContent);
  check(!sel.disabled && !$(d, "ttSectionSave").disabled, "  and the picker can be used again");
  check(errors.length === 0, "no page errors " + errors.join("; "));
}

console.log("6c. A student with no section is asked to choose one");
{
  const admin = await login("adm-100001");
  const student = await login("cs-9255101");
  const put = (body) => fetch(API + "/api/admin/users/" + student.me.id, { method: "PUT",
    headers: { "Content-Type": "application/json", Accept: "application/json", Authorization: "Bearer " + admin.token }, body: JSON.stringify(body) });
  check((await put({ section_id: null })).status === 200, "an admin cleared their section");
  const { w, d } = await open("my-timetable.html", student, { wait: 2500 });
  check(/Choose it below/.test($(d, "ttMsg").textContent) && !d.querySelector(".tt-class"), "no week; they're told to choose: " + $(d, "ttMsg").textContent);
  const sel = $(d, "ttSection");
  check(sel.value === "" && sel.options[0].textContent === "Choose your section" && $(d, "ttSectionSave").disabled,
    "  the picker starts on \"Choose your section\"");
  sel.value = [...sel.options].find((o) => o.textContent === "BSCS-3A").value;   // back where the seed had them
  sel.dispatchEvent(new w.Event("change"));
  $(d, "ttSectionForm").dispatchEvent(new w.Event("submit", { cancelable: true }));
  await new Promise((r) => setTimeout(r, 1500));
  check((await login("cs-9255101")).me.section_id === Number(sel.value), "chosen and saved");
}

console.log("7. Mock mode says it needs the backend");
{
  const { d } = await open("my-timetable.html", "se-9244330", { mock: true, wait: 800 });
  check(/Demo mode/.test($(d, "ttSummary").textContent) && !d.querySelector(".tt-class"), "demo-mode notice, no classes");
}

done();
