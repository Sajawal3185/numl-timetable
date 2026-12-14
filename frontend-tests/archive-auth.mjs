// The Archive's login, admin login, signup and forgot password pages (decided
// 30 Nov: students only; admins on their own page), against a freshly seeded
// local backend that has test.admin@gmail.com (README.md).
import { API, open, check, done, choose, submit, sleep, lastCode, login } from "./lib.mjs";

const STUDENT = "numl-f24-55555@numls.edu.pk";
const DEMO_STUDENT = "numl-f23-44330@numls.edu.pk";   // se-9244330's email (DemoSeed::STUDENT_EMAILS)
const ADMIN = process.env.ADMIN_EMAIL || "test.admin@gmail.com";
const PW = "student-pass-1";

const $ = (d, id) => d.getElementById(id);
const text = (d, id) => $(d, id).textContent;
const saved = (w) => JSON.parse(w.localStorage.getItem("numlUser") || "null");

/* Until the form has answered: its message no longer ends in "…" (Sending…, Checking…).
   A fixed wait was too short when the console email was slow. */
async function answered(d, msgId) {
  await sleep(100);
  for (let i = 0; i < 150 && /…$/.test(text(d, msgId)); i++) await sleep(100);
  await sleep(150);
}

async function tryLogin(page, identifier, password) {
  const { w, d, errors } = await open(page);
  $(d, "identifier").value = identifier;
  $(d, "password").value = password;
  submit(w, $(d, "loginForm"));
  // until the page answers (a message, or a saved user); a cold server can take a few seconds
  for (let i = 0; i < 60 && !text(d, "msg") && !saved(w); i++) await sleep(100);
  await sleep(100);
  return { w, d, errors, msg: text(d, "msg"), link: d.querySelector("#msg a") };
}

console.log("1. Student login: students only, with their NUML email only");
{
  const r = await tryLogin("login.html", DEMO_STUDENT, "frontend-test-1");
  check(saved(r.w) && saved(r.w).role === "student" && r.msg === "", "a student logs in with their NUML email: " + r.msg);

  // Email only (Amna's review of #133): a roll number or ID is refused before anything is sent.
  for (const who of ["se-9244330", "numl-f24-26789"]) {
    const t = await tryLogin("login.html", who, "frontend-test-1");
    check(/Log in with your NUML email/.test(t.msg) && !t.w.localStorage.getItem("numlToken") && !saved(t.w),
      `"${who}" is refused in the page: ${t.msg}`);
  }

  // Staff who type their email are turned away by role, and their token is thrown away.
  // (The demo's staff have no email, so these are made here; CS has no HOD or coordinator.)
  const admin = await login(ADMIN, "frontend-test-1");
  const depts = await (await fetch(API + "/api/departments", { headers: { Authorization: "Bearer " + admin.token } })).json();
  const dept = (code) => depts.find((x) => x.code === code).id;
  for (const [role, email, code] of [["teacher", "staff.email@numl.edu.pk", "SE"], ["hod", "hod.email@numl.edu.pk", "CS"],
    ["coordinator", "crd.email@numl.edu.pk", "CS"]]) {
    const made = await fetch(API + "/api/auth/users", {
      method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + admin.token },
      body: JSON.stringify({ name: "Staff " + role, identifier: email, password: "frontend-test-1", role, department_id: dept(code) })
    });
    check(made.status === 201, `a ${role} with a NUML staff email exists: ${made.status}`);
    const t = await tryLogin("login.html", email, "frontend-test-1");
    check(/The Archive is for students/.test(t.msg), `a ${role} is turned away: ${t.msg}`);
    check(!t.w.localStorage.getItem("numlToken") && !saved(t.w), "  and their token is thrown away");
  }

  const a = await tryLogin("login.html", ADMIN, "frontend-test-1");
  check(/admin page/.test(a.msg) && a.link && a.link.getAttribute("href") === "admin-login.html",
    "an admin is pointed to the admin login: " + a.msg);
  check(!a.w.localStorage.getItem("numlToken"), "  and nothing is kept");

  const bad = await tryLogin("login.html", DEMO_STUDENT, "wrong-password");
  check(bad.msg === "Wrong email or password", "wrong password: " + bad.msg);

  const { d } = await open("login.html");
  const hrefs = [...d.querySelectorAll("a")].map((x) => x.getAttribute("href"));
  check(hrefs.includes("signup.html") && hrefs.includes("forgot-password.html") && hrefs.includes("admin-login.html"),
    "links: signup, forgot password, admin login");
  check(!hrefs.some((h) => /from=archive|timetable\/signup/.test(h)), "no more shared Timetable signup links");
}

console.log("2. Admin login: admins only");
{
  const r = await tryLogin("admin-login.html", ADMIN, "frontend-test-1");
  check(saved(r.w) && saved(r.w).role === "admin", "an admin logs in with a personal email: " + r.msg);

  const s = await tryLogin("admin-login.html", "se-9244330", "frontend-test-1");
  check(/This login is for admins/.test(s.msg) && s.link && s.link.getAttribute("href") === "login.html",
    "a student is pointed to the student login: " + s.msg);
  check(!s.w.localStorage.getItem("numlToken"), "  and nothing is kept");

  const h = await tryLogin("admin-login.html", "hod-100301", "frontend-test-1");
  check(/This login is for admins/.test(h.msg), "an HOD is not an Archive admin any more: " + h.msg);
  check(/use the Timetable/.test(h.msg) && h.link && h.link.getAttribute("href") === "timetable/timetable-login.html",
    "  and is sent to the Timetable, not to the student login: " + h.msg);

  const { d } = await open("admin-login.html");
  const hrefs = [...d.querySelectorAll("a")].map((x) => x.getAttribute("href"));
  check(!hrefs.includes("signup.html"), "no signup link");
  check(hrefs.includes("forgot-password.html?for=admin"), "a forgot link for admins");
}

console.log("2b. A refused login keeps the session another tab is using (review of #133)");
{
  const student = await login("se-9244330");
  const { w, d } = await open("admin-login.html", student);   // a student's session; this page doesn't skip the form for it
  $(d, "identifier").value = "tr-100201";
  $(d, "password").value = "frontend-test-1";
  submit(w, $(d, "loginForm"));
  for (let i = 0; i < 60 && !text(d, "msg"); i++) await sleep(100);
  check(/This login is for admins/.test(text(d, "msg")), "the teacher is refused: " + text(d, "msg"));
  check(w.localStorage.getItem("numlToken") === student.token && saved(w) && saved(w).role === "student",
    "the student's session is still there");

  $(d, "password").value = "wrong-password";
  submit(w, $(d, "loginForm"));
  await sleep(1500);
  check(w.localStorage.getItem("numlToken") === student.token, "a wrong password doesn't wipe it either");
  check($(d, "identifier").type === "text" && $(d, "identifier").inputMode === "email",
    "the admin field is type=text (browsers would block a non-email identifier), inputmode=email");
}

console.log("3. Which login page a logged-out visitor is sent to");
{
  const { w } = await open("review-uploads.html");
  check(w.NUML.loginPage() === "admin-login.html", "review page -> admin login");
  const p = await open("pastpapers.html");
  check(p.w.NUML.loginPage() === "login.html", "past papers -> student login");
  const admin = await login(ADMIN);
  const a = await open("pastpapers.html", admin);
  check(a.w.NUML.loginPage() === "admin-login.html", "an admin's session -> admin login (on logout)");
  check(a.w.NUML.isAdmin({ role: "hod" }) === false, "HOD is not an Archive admin in the page either");

  // An old teacher/HOD session (from before the Archive was students + admins
  // only) is dropped on a protected page; the Timetable's own session stays.
  const hod = await login("hod-100301");
  const o = await open("dashboard.html", hod);
  check(!o.w.localStorage.getItem("numlToken") && !o.w.localStorage.getItem("numlUser"),
    "an old HOD session on an Archive page is dropped");
  check(o.w.localStorage.getItem("ttAuthToken") === hod.token, "  the Timetable's session is not touched");
  const sl = await open("login.html?staff=1");
  const link = sl.d.querySelector("#msg a");
  check(/use the Timetable/.test(text(sl.d, "msg")) && link && link.getAttribute("href") === "timetable/timetable-login.html",
    "  and the student login says where their account works: " + text(sl.d, "msg"));
}

console.log("4. Signup: students only in this page (teachers use the Timetable's)");
{
  const { w, d, errors } = await open("signup.html");
  const tryEmail = async (email) => { $(d, "suEmail").value = email; submit(w, $(d, "suEmailStep")); await sleep(800); return text(d, "suEmailMsg"); };
  check(/Teachers sign up in the Timetable/.test(await tryEmail("ali.khan@numl.edu.pk")), "a staff email is refused in the page");
  check(/Signup is for students/.test(await tryEmail("someone@gmail.com")), "a gmail address is refused");
  check(/not in a format we know/.test(await tryEmail("ali@numlit.edu.pk")), "a non-student @numlit address is refused");

  // The endpoints are shared: a staff email makes a teacher (decided 3 Dec; the
  // Timetable's signup page), never more, and the Archive's student login turns
  // teachers away (section 1). Another domain is refused by the server too.
  const direct = await fetch(API + "/api/auth/signup", {
    method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ email: "ali.khan@gmail.com", name: "Ali", department_id: 1, password: PW })
  });
  const body = await direct.json();
  // The status and "no code sent", not the wording, which differs when teacher signup is closed.
  check(direct.status === 400 && lastCode("ali.khan@gmail.com") === null, "the server refuses a non-NUML email: " + direct.status + " " + body.detail);

  await tryEmail(STUDENT.toUpperCase());
  check(!$(d, "suDetailsStep").hidden, "student email -> details form (any case)");
  choose(d, "suDept", "Software"); await sleep(50);
  choose(d, "suSection", "BSSE-5A");
  $(d, "suName").value = "Test Student";
  $(d, "suRoll").value = "se-9244330";   // a demo student's roll number
  $(d, "suPassword").value = PW; $(d, "suPassword2").value = PW + "x";
  submit(w, $(d, "suDetailsStep")); await answered(d, "suDetailsMsg");
  check(/don't match/.test(text(d, "suDetailsMsg")), "mismatched passwords are caught in the page");
  $(d, "suPassword2").value = PW;
  submit(w, $(d, "suDetailsStep")); await answered(d, "suDetailsMsg");
  check(/roll number already has an account/.test(text(d, "suDetailsMsg")), "a taken roll number: " + text(d, "suDetailsMsg"));

  $(d, "suRoll").value = "SE-9255555";
  submit(w, $(d, "suDetailsStep")); await answered(d, "suDetailsMsg");
  check(!$(d, "suCodeStep").hidden, "code step shown: " + text(d, "suDetailsMsg"));
  check($(d, "suPassword").value === "" && $(d, "suPassword2").value === "", "passwords cleared once sent");
  check($(d, "suResend").disabled && /\(\d+s\)/.test(text(d, "suResend")), "resend waits: " + text(d, "suResend"));

  const code = lastCode(STUDENT);
  check(/^\d{6}$/.test(code || ""), "a code was emailed (console log)");
  $(d, "suCode").value = code === "000000" ? "111111" : "000000";
  submit(w, $(d, "suCodeStep")); await answered(d, "suCodeMsg");
  check(/wrong or has expired/.test(text(d, "suCodeMsg")), "wrong code: " + text(d, "suCodeMsg"));
  $(d, "suCode").value = code;
  submit(w, $(d, "suCodeStep")); await answered(d, "suCodeMsg");
  const user = saved(w);
  check(user && user.role === "student" && user.identifier === "numl-f24-55555", "logged in as the new student: " + (user && user.identifier));
  check(!!w.localStorage.getItem("numlToken"), "  with a token");
  check(errors.length === 0, "no page errors " + errors.join("; "));

  const again = await tryLogin("login.html", STUDENT, PW);
  check(saved(again.w) && saved(again.w).role === "student", "the new student can log in on the student page with their email");
}

console.log("5. Five wrong codes close the code form");
{
  const email = "numl-f24-55566@numls.edu.pk";
  const { w, d } = await open("signup.html");
  $(d, "suEmail").value = email; submit(w, $(d, "suEmailStep")); await sleep(800);
  choose(d, "suDept", "Software"); await sleep(50); choose(d, "suSection");
  $(d, "suName").value = "Locked Out"; $(d, "suRoll").value = "se-9255566";
  $(d, "suPassword").value = PW; $(d, "suPassword2").value = PW;
  submit(w, $(d, "suDetailsStep")); await answered(d, "suDetailsMsg");
  const good = lastCode(email);
  const bad = good === "000000" ? "111111" : "000000";
  for (let i = 0; i < 5; i++) {
    $(d, "suCode").value = bad;
    $(d, "suCodeBtn").disabled = false;
    submit(w, $(d, "suCodeStep")); await answered(d, "suCodeMsg");
  }
  check(/locked for an hour/.test(text(d, "suCodeMsg")), "locked: " + text(d, "suCodeMsg"));
  check($(d, "suCode").disabled && $(d, "suResend").disabled, "code field and resend closed");
}

console.log("6. Forgot password");
{
  const NEW = "student-pass-2";
  const { w, d, errors } = await open("forgot-password.html");
  $(d, "fpId").value = "numl-f24-55555";   // the ID alone: email only, as on the login
  submit(w, $(d, "fpIdStep")); await answered(d, "fpIdMsg");
  check(/not a roll number or ID/.test(text(d, "fpIdMsg")) && $(d, "fpResetStep").hidden, "an ID is refused: " + text(d, "fpIdMsg"));
  $(d, "fpId").value = STUDENT;
  submit(w, $(d, "fpIdStep")); await answered(d, "fpIdMsg");
  check(!$(d, "fpResetStep").hidden, "code + new password step: " + text(d, "fpIdMsg"));
  await sleep(300);
  const code = lastCode(STUDENT);
  $(d, "fpCode").value = code;
  $(d, "fpPassword").value = NEW; $(d, "fpPassword2").value = NEW;
  submit(w, $(d, "fpResetStep")); await answered(d, "fpResetMsg");
  check(!$(d, "fpDone").hidden, "password changed: " + text(d, "fpResetMsg"));
  check(errors.length === 0, "no page errors " + errors.join("; "));
  check((await login("numl-f24-55555", NEW)).status === 200, "the new password works");
  check((await login("numl-f24-55555", PW)).status === 401, "the old one doesn't");
  const hrefs = [...d.querySelectorAll("a")].map((x) => x.getAttribute("href"));
  check(hrefs.includes("login.html") && hrefs.includes("signup.html") && !hrefs.some((h) => /timetable/.test(h)), "links stay on the Archive");
}

console.log("6b. An admin resets their own password (code to the personal email)");
{
  const NEW = "admin-pass-2";
  const { w, d, errors } = await open("forgot-password.html?for=admin");
  const hrefs = [...d.querySelectorAll("a:not([hidden])")].map((x) => x.getAttribute("href"));
  check(hrefs.includes("admin-login.html") && !hrefs.includes("login.html"), "links lead back to the admin login");
  check(d.getElementById("fpSignup").hidden, "no student signup link");
  $(d, "fpId").value = ADMIN;
  submit(w, $(d, "fpIdStep")); await answered(d, "fpIdMsg");
  $(d, "fpCode").value = lastCode(ADMIN);
  check($(d, "fpPassword").placeholder === "12 to 72 characters", "admin mode asks for 12+: " + $(d, "fpPassword").placeholder);
  $(d, "fpPassword").value = "eleven-char"; $(d, "fpPassword2").value = "eleven-char";
  submit(w, $(d, "fpResetStep")); await sleep(300);
  check(/Password must be at least 12 characters/.test(text(d, "fpResetMsg")) && $(d, "fpDone").hidden,
    "11 characters are refused in the page: " + text(d, "fpResetMsg"));
  $(d, "fpPassword").value = NEW; $(d, "fpPassword2").value = NEW;
  submit(w, $(d, "fpResetStep")); await answered(d, "fpResetMsg");
  check(!$(d, "fpDone").hidden, "admin password changed: " + text(d, "fpResetMsg"));
  check(errors.length === 0, "no page errors " + errors.join("; "));
  const r = await tryLogin("admin-login.html", ADMIN, NEW);
  check(saved(r.w) && saved(r.w).role === "admin", "the admin logs in with the new password");
  check((await login(ADMIN)).status === 401, "the old one doesn't");
}

console.log("6c. The pages tell an email lock from the per-address limit by the detail");
{
  const { w } = await open("signup.html");
  const isLockout = w.NUML.authSteps.isLockout;
  check(isLockout({ status: 429, detail: "Too many attempts. Try again later.", retryAfter: null }), "the lock's detail is a lockout");
  check(!isLockout({ status: 429, detail: "Too Many Attempts.", retryAfter: null }),
    "the per-address limit is not, even when Retry-After can't be read (CORS)");
  check(!isLockout({ status: 429, detail: "Too Many Attempts.", retryAfter: 30 }), "nor with Retry-After");

  w.fetch = async () => new Response(JSON.stringify({ detail: [{ msg: "Name is required." }, "Email is too long."] }), { status: 422 });
  const message = await w.NUML.api("/api/anything").then(() => "no error", (e) => e.message);
  check(message === "Name is required. Email is too long.", "a list of errors is shown as one sentence: " + message);
}
{
  const { d } = await open("forgot-password.html?for=admin");
  check(/admin email/.test(text(d, "fpIntro")) && /admin:reset-password/.test(text(d, "fpNoEmail")), "admin wording on the forgot page");
  const s2 = await open("forgot-password.html");
  check(/NUML email/.test(text(s2.d, "fpIntro")) && /ask an admin/.test(text(s2.d, "fpNoEmail")), "student wording, with the no-email line");
}

console.log("7. Archive review is admin-only on the server");
{
  const hod = await login("hod-100301");
  const r = await fetch(API + "/api/exam-papers?status=pending", { headers: { Authorization: "Bearer " + hod.token, Accept: "application/json" } });
  check(r.status === 403, "HOD gets 403 on the review queue: " + r.status);
  const admin = await login(ADMIN, "admin-pass-2");
  const a = await fetch(API + "/api/exam-papers?status=pending", { headers: { Authorization: "Bearer " + admin.token, Accept: "application/json" } });
  check(a.status === 200, "an admin gets the queue: " + a.status);
}

console.log("8. Mock mode: signup and forgot say they need the backend");
{
  const s = await open("signup.html", null, { mock: true });
  check(!$(s.d, "suDemo").hidden && $(s.d, "suEmail").disabled, "signup closed in mock mode");
  const f = await open("forgot-password.html", null, { mock: true });
  check(!$(f.d, "fpDemo").hidden && $(f.d, "fpId").disabled, "forgot password closed in mock mode");
}

done();
