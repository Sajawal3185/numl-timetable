// Software and Tools (html/tools-resources.html): the list from the API (the 60
// starting tools), search and filters, an admin adding, editing and deleting a
// tool, and mock mode. Needs the demo seed (which adds the 60 tools) on a fresh
// database, and the backend with #144 (courses and platforms).
import { open, check, done, submit, sleep, login, API } from "./lib.mjs";

const $ = (d, id) => d.getElementById(id);
const text = (d, id) => $(d, id).textContent;

async function until(fn, ms = 4000) {
  for (let t = 0; t < ms; t += 100) {
    if (fn()) return true;
    await sleep(100);
  }
  return fn();
}

const cards = (d) => [...$(d, "list").querySelectorAll(".card")];
const titles = (d) => cards(d).map((c) => c.querySelector("h3").textContent);
const cardOf = (d, name) => cards(d).find((c) => c.querySelector("h3").textContent === name);
function filter(w, d, id, value) {
  $(d, id).value = value;
  $(d, id).dispatchEvent(new w.Event(id === "search" ? "input" : "change"));
}

console.log("1. A student browses the list");
{
  const { w, d, errors } = await open("tools-resources.html", "se-9244330", { wait: 1500 });
  await until(() => /tools?$/.test(text(d, "count")));
  check(text(d, "count") === "60 tools" && cards(d).length === 12, "60 tools, 12 on a page: " + text(d, "count"));
  check(/Page 1 of 5/.test(text(d, "pagination")), "five pages");
  check([...$(d, "os").options].map((o) => o.value).includes("Linux") && $(d, "category").options.length > 3, "filters filled from the list");
  filter(w, d, "search", "intellij");
  check(titles(d).join() === "IntelliJ IDEA Community", "search: " + titles(d).join(", "));
  const idea = cardOf(d, "IntelliJ IDEA Community");
  check(/Courses: Object Oriented Programming/.test(idea.textContent) && idea.querySelectorAll(".os-label").length === 3
    && idea.querySelectorAll("details li").length === 3, "the card has courses, systems and steps");
  filter(w, d, "search", "");
  filter(w, d, "course", "Data Structures");
  check(cards(d).length > 0 && cards(d).every((c) => /Data Structures/.test(c.textContent)), "course filter: " + text(d, "count"));
  check($(d, "resAdmin").hidden && !d.querySelector(".res-card-admin"), "no admin form or buttons for a student");
  check(errors.length === 0, "no page errors " + errors.join("; "));
}

console.log("2. An admin adds, edits and deletes a tool");
{
  const admin = await login("adm-100001");
  const { w, d, errors } = await open("tools-resources.html", admin, { wait: 1500 });
  await until(() => text(d, "count") === "60 tools");
  check(!$(d, "resAdmin").hidden && cards(d).every((c) => !!c.querySelector(".res-card-admin")), "the form and Edit/Delete on each card");

  $(d, "rfName").value = "Test Tool";
  $(d, "rfLink").value = "ftp://example.org";
  submit(w, $(d, "rfForm"));
  check(/starts with http/.test(text(d, "rfMsg")), "a non-web link is refused in the page");
  // Eisha's review of #150: the whole link is parsed (new URL), not just its start.
  for (const bad of ["http://", "https://", "http//example.org", "example.org/tool", "https://exa mple.org", "https:// example.org", "javascript:alert(1)"]) {
    $(d, "rfLink").value = bad;
    $(d, "rfMsg").textContent = "";
    submit(w, $(d, "rfForm"));
    check(/starts with http/.test(text(d, "rfMsg")), "a malformed link is refused in the page: " + bad);
  }
  check(text(d, "count") === "60 tools", "nothing was sent for them");

  $(d, "rfLink").value = "https://example.org/test-tool";
  $(d, "rfCategory").value = "Testing";
  $(d, "rfCourses").value = "Web Engineering ,  Software Quality Engineering";
  $(d, "rfSteps").value = "Download it.\n\n  Run the installer.  \n";
  [...d.querySelectorAll("#rfForm fieldset input")].forEach((box) => { box.checked = box.value !== "macOS"; });
  submit(w, $(d, "rfForm"));
  await until(() => text(d, "count") === "61 tools");
  check(/"Test Tool" added/.test(text(d, "rfMsg")) && text(d, "count") === "61 tools", "added: " + text(d, "rfMsg"));
  filter(w, d, "search", "test tool");
  const card = cardOf(d, "Test Tool");
  check(!!card && /Courses: Web Engineering, Software Quality Engineering/.test(card.textContent)
    && [...card.querySelectorAll(".os-label")].map((s) => s.textContent).join() === "Windows,Linux"
    && [...card.querySelectorAll("details li")].map((s) => s.textContent).join("|") === "Download it.|Run the installer.",
    "saved tidy: courses, systems and steps");

  [...card.querySelectorAll("button")].find((b) => b.textContent === "Edit").click();
  check($(d, "rfName").value === "Test Tool" && $(d, "rfSave").textContent === "Save changes", "Edit fills the form");
  $(d, "rfCategory").value = "Linters";   // a word not on the card already ("Quality" is in its courses)
  submit(w, $(d, "rfForm"));
  await until(() => /saved/.test(text(d, "rfMsg")));
  await until(() => /Linters/.test((cardOf(d, "Test Tool") || {}).textContent || "") && text(d, "count") === "1 tool");   // the list reloads after the message
  check(/Linters/.test(cardOf(d, "Test Tool").textContent) && text(d, "count") === "1 tool", "edited, still one: " + text(d, "rfMsg") + " | " + text(d, "count"));

  [...cardOf(d, "Test Tool").querySelectorAll("button")].find((b) => b.textContent === "Delete").click();   // confirm() says yes
  await until(() => /deleted/.test(text(d, "rfMsg")));
  filter(w, d, "search", "");
  await until(() => text(d, "count") === "60 tools");
  check(text(d, "count") === "60 tools", "deleted: back to 60: " + text(d, "count"));
  check(errors.length === 0, "no page errors " + errors.join("; "));
}

console.log("2b. A student calling the API directly is refused (Eisha's review of #150)");
{
  // Hiding the form is not the guard: the backend allows writes to admins only (#144).
  const student = await login("se-9244330");
  const call = (method, path, body) => fetch(API + "/api/software-resources" + path, {
    method, headers: { Authorization: "Bearer " + student.token, "Content-Type": "application/json", Accept: "application/json" },
    body: body && JSON.stringify(body) });
  const list = await (await call("GET", "?limit=300")).json();
  const id = list[0].id;
  const tool = { name: "Student Tool", download_url: "https://example.org/x" };
  check((await call("POST", "", tool)).status === 403, "POST is 403 for a student");
  check((await call("PUT", "/" + id, { name: "Renamed by a student" })).status === 403, "PUT is 403 for a student");
  check((await call("DELETE", "/" + id)).status === 403, "DELETE is 403 for a student");
  const after = await (await call("GET", "/" + id)).json();
  check(after.name === list[0].name && (await (await call("GET", "?limit=300")).json()).length === 60, "the list is unchanged");
}

console.log("2c. Failed requests and long lists (Eisha's review of #150)");
{
  // Loading fails: the reason is shown instead of an empty list.
  const failLoad = (w) => {
    const real = w.fetch;
    w.fetch = (u, o) => (/\/api\/software-resources/.test(String(u)) && (!o || !o.method || o.method === "GET")
      ? Promise.resolve(new Response(JSON.stringify({ detail: "Server error" }), { status: 500, headers: { "Content-Type": "application/json" } }))
      : real(u, o));
  };
  {
    const { d } = await open("tools-resources.html", "se-9244330", { wait: 1500, setup: failLoad });
    await until(() => /Could not load/.test(text(d, "list")));
    check(/Could not load the tools: Server error/.test(text(d, "list")) && cards(d).length === 0 && text(d, "count") === "",
      "a failed load says why: " + text(d, "list"));
  }

  // Saving fails: the server's reason is shown, the form keeps what was typed, the button works again.
  const admin = await login("adm-100001");
  const failSave = (w) => {
    const real = w.fetch;
    w.fetch = (u, o) => (/\/api\/software-resources/.test(String(u)) && o && o.method === "POST"
      ? Promise.resolve(new Response(JSON.stringify({ detail: "download_url must be an http or https URL" }), { status: 422, headers: { "Content-Type": "application/json" } }))
      : real(u, o));
  };
  {
    const { w, d, errors } = await open("tools-resources.html", admin, { wait: 1500, setup: failSave });
    await until(() => text(d, "count") === "60 tools");
    $(d, "rfName").value = "Refused Tool";
    $(d, "rfLink").value = "https://example.org/refused";
    submit(w, $(d, "rfForm"));
    await until(() => /must be an http/.test(text(d, "rfMsg")));
    check(/must be an http or https URL/.test(text(d, "rfMsg")) && $(d, "rfMsg").classList.contains("error"), "a failed save shows the server's reason: " + text(d, "rfMsg"));
    check($(d, "rfName").value === "Refused Tool" && !$(d, "rfSave").disabled && text(d, "count") === "60 tools",
      "the form keeps what was typed, Save works again, the list is unchanged");
    check(errors.length === 0, "no page errors " + errors.join("; "));
  }

  // More than 300 tools (the backend's per-request limit): the page asks again with skip.
  const many = (w) => {
    const real = w.fetch;
    w.fetch = (u, o) => {
      const url = new URL(String(u), w.location.href);
      if (url.pathname !== "/api/software-resources" || (o && o.method && o.method !== "GET")) return real(u, o);
      const skip = Number(url.searchParams.get("skip") || 0), limit = Number(url.searchParams.get("limit"));
      const total = 305;
      const rows = Array.from({ length: Math.max(0, Math.min(limit, total - skip)) }, (_, i) => ({
        id: skip + i + 1, name: "Tool " + String(skip + i + 1).padStart(3, "0"), category: "Testing",
        download_url: "https://example.org/" + (skip + i + 1), description: null, instructions: null, courses: null, platforms: null }));
      return Promise.resolve(new Response(JSON.stringify(rows), { status: 200, headers: { "Content-Type": "application/json" } }));
    };
  };
  {
    const { d } = await open("tools-resources.html", "se-9244330", { wait: 1500, setup: many });
    await until(() => /tools?$/.test(text(d, "count")));
    check(text(d, "count") === "305 tools", "305 tools, loaded in two requests: " + text(d, "count"));
  }
}

console.log("2d. Guards from Taha's review of #150");
{
  const list = (rows) => (w) => {
    const real = w.fetch;
    w.fetch = (u, o) => {
      const url = new URL(String(u), w.location.href);
      if (url.pathname !== "/api/software-resources" || (o && o.method && o.method !== "GET")) return real(u, o);
      return Promise.resolve(new Response(JSON.stringify(rows(url)), { status: 200, headers: { "Content-Type": "application/json" } }));
    };
  };
  const tool = (id, url) => ({ id, name: "Tool " + id, category: "Testing", download_url: url, description: null, instructions: null, courses: null, platforms: null });

  // a backend that ignores skip sends full pages forever: the page stops after 20 requests
  let asked = 0;
  {
    const { d } = await open("tools-resources.html", "se-9244330", { wait: 1500,
      setup: list(() => { asked++; return Array.from({ length: 300 }, (_, i) => tool(i + 1, "https://example.org/" + i)); }) });
    await until(() => /Could not load/.test(text(d, "list")));
    check(/the list did not end after 20 requests/.test(text(d, "list")) && asked === 20, "endless pages stop at 20 requests: " + asked + " | " + text(d, "list"));
  }

  // a link that isn't http(s) is not clickable, whatever the backend sent
  {
    const { d } = await open("tools-resources.html", "se-9244330", { wait: 1500,
      setup: list(() => [tool(1, "javascript:alert(1)"), tool(2, "https://example.org/ok")]) });
    await until(() => text(d, "count") === "2 tools");
    const bad = cardOf(d, "Tool 1"), good = cardOf(d, "Tool 2");
    check(!bad.querySelector("a[href]") && /No download link yet/.test(bad.textContent), "a javascript: link gets no button");
    check(good.querySelector("a[href]").getAttribute("href") === "https://example.org/ok", "an https link still does");
  }

  // a double-click on Delete sends one request
  {
    const admin = await login("adm-100001");
    let deletes = 0;
    const slowDelete = (w) => {
      const real = w.fetch;
      w.fetch = (u, o) => (o && o.method === "DELETE"
        ? (deletes++, sleep(300).then(() => new Response(null, { status: 204 })))
        : real(u, o));
    };
    const { d } = await open("tools-resources.html", admin, { wait: 1500, setup: slowDelete });
    await until(() => text(d, "count") === "60 tools");
    const del = [...cards(d)[0].querySelectorAll("button")].find((b) => b.textContent === "Delete");
    del.click();
    del.click();
    await until(() => /deleted/.test(text(d, "rfMsg")));
    check(deletes === 1, "one DELETE for a double-click: " + deletes);
  }
}

console.log("3. Mock mode: the same 60 tools from mock/, no form");
{
  const { d } = await open("tools-resources.html", "se-9244330", { mock: true, wait: 1500 });
  await until(() => /tools?$/.test(text(d, "count")));
  check(text(d, "count") === "60 tools" && $(d, "resAdmin").hidden, "mock: " + text(d, "count"));
}

done();
