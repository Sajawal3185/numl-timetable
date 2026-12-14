/* ==========================================================================
   students.js  -  admin-students.html (admins only). Needs common.js, api.js.

   Finding and fixing a student's account (the backend's users screen):
     GET /api/admin/users?role=student&search=&department_id=&limit=
         search: part of the name, email, login ID or roll number
     PUT /api/admin/users/{id} {roll_number}   correct it, or null to free it
         (one account per roll number: the backend answers 409 if another
         account has it, and signup tells a student to ask an admin then)
     PUT /api/admin/users/{id} {password}      only for an account with no email
         (a roster student who can't use Forgot password); their old sessions end
     PUT /api/admin/users/{id} {section_id}    move them to another section (their
         department follows it); students can also do it on My Timetable

   The backend checks the role on every call; the check below only keeps
   others off the page. Text from the server goes in with textContent only.
   ========================================================================== */
(function () {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const PAGE = 50;
  const MIN_PASSWORD = 8;

  if (!NUML.isAdmin(NUML.getUser())) {
    window.location.replace(NUML.homeFor(NUML.getUser()));
    return;
  }

  let sectionById = new Map();
  let deptById = new Map();

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function show(text, kind) {
    const msg = $("stMsg");
    msg.textContent = text || "";
    msg.className = "form-msg" + (kind ? " " + kind : "");
  }

  function button(text, onClick, solid) {
    const b = el("button", "btn small " + (solid ? "solid" : "dark"), text);
    b.type = "button";
    b.addEventListener("click", onClick);
    return b;
  }

  async function loadLookups() {
    try {
      const [departments, sections] = await Promise.all([NUML.api("/api/departments"), NUML.api("/api/sections")]);
      deptById = new Map(departments.map((d) => [d.id, d]));
      sectionById = new Map(sections.map((s) => [s.id, s]));
      departments.forEach((d) => {
        const o = el("option", null, d.name + " (" + d.code + ")");
        o.value = String(d.id);
        $("stDept").appendChild(o);
      });
    } catch (err) {
      show("Could not load the departments: " + err.message, "error");
    }
  }

  function where(u) {
    const section = u.section_id != null ? sectionById.get(u.section_id) : null;
    const dept = u.department_id != null ? deptById.get(u.department_id) : null;
    return [section ? section.name : null, dept ? dept.code : null].filter(Boolean).join(" · ");
  }

  /* Only the newest search may draw the table: a slower, older one (the department
     changed quickly twice) is dropped when it answers. True if this search drew it. */
  let searchRun = 0;
  async function search(event) {
    if (event) event.preventDefault();
    const run = ++searchRun;
    const params = new URLSearchParams({ role: "student", limit: String(PAGE + 1) });
    const q = $("stQuery").value.trim();
    if (q) params.set("search", q);
    if ($("stDept").value) params.set("department_id", $("stDept").value);

    $("stFind").disabled = true;
    show("Searching…");
    let rows;
    try {
      rows = await NUML.api("/api/admin/users?" + params.toString());
    } catch (err) {
      if (run !== searchRun) return false;
      $("stFind").disabled = false;
      show(err.message, "error");
      return false;
    }
    if (run !== searchRun) return false;
    $("stFind").disabled = false;
    render(rows.slice(0, PAGE));
    if (rows.length > PAGE) show("Showing the first " + PAGE + ". Type more of the name, email or roll number to narrow it down.");
    else show(rows.length === 1 ? "1 student found." : rows.length + " students found.");
    return true;
  }

  function render(rows) {
    const table = $("stTable");
    table.replaceChildren();
    if (!rows.length) return;
    const head = el("thead");
    const tr = el("tr");
    ["Student", "Email", "Section", "Roll number", "Password"].forEach((h) => {
      const th = el("th", null, h);
      th.scope = "col";
      tr.appendChild(th);
    });
    head.appendChild(tr);
    const body = el("tbody");
    rows.forEach((u) => body.appendChild(row(u)));
    table.append(head, body);
  }

  function row(u) {
    const who = el("td");
    who.append(el("strong", null, u.name), el("small", "st-login", u.identifier));
    if (!u.is_active) who.appendChild(el("small", "st-flag", "Deactivated"));

    const email = el("td", null, u.email ? u.email + (u.email_verified ? "" : " (not verified)") : "No email (roster account)");

    // Roll number: correct it, or free it for the student it really belongs to.
    const roll = el("input");
    roll.type = "text";
    roll.maxLength = 20;
    roll.value = u.roll_number || "";
    roll.placeholder = "Not set";
    roll.setAttribute("aria-label", "Roll number of " + u.name);
    const rollCell = el("td", "st-roll");
    rollCell.append(roll, button("Save", () => {
      const value = roll.value.trim().toLowerCase();
      if (!value) {   // freeing a roll number goes through "Free it" and its confirm, never an empty Save
        show(u.roll_number ? "Use Free it to remove a roll number." : "Type a roll number first.", "error");
        roll.focus();
        return;
      }
      saveRoll(u, value);
    }, true));
    if (u.roll_number) {
      rollCell.appendChild(button("Free it", () => {
        if (window.confirm("Free roll number " + u.roll_number + " from " + u.name + "'s account?\n\n" +
          "They keep their account. The roll number can then be used by the student it belongs to.")) {
          saveRoll(u, null);
        }
      }));
    }

    // Password: only an account without an email (it can't use Forgot password).
    const passCell = el("td", "st-pass");
    if (u.email) {
      passCell.appendChild(el("small", null, "Uses Forgot password"));
    } else {
      const pass = el("input");
      pass.type = "password";
      pass.autocomplete = "new-password";
      pass.placeholder = MIN_PASSWORD + "+ characters";
      pass.setAttribute("aria-label", "New password for " + u.name);
      passCell.append(pass, button("Set password", () => setPassword(u, pass)));
    }

    const tr = el("tr");
    tr.append(who, email, sectionCell(u), rollCell, passCell);
    return tr;
  }

  /* Section: every section, grouped by department; Save section moves the student there.
     Without the section list (it failed to load), the cell only says where they are. */
  function sectionCell(u) {
    const cell = el("td", "st-roll");
    if (!sectionById.size) {
      cell.textContent = where(u) || "—";
      return cell;
    }
    const select = el("select");
    select.setAttribute("aria-label", "Section of " + u.name);
    const option = (value, text) => { const o = el("option", null, text); o.value = value; return o; };
    if (u.section_id == null || !sectionById.has(u.section_id)) select.appendChild(option("", "No section"));
    const groups = new Map();
    sectionById.forEach((s) => {
      if (!groups.has(s.department_id)) groups.set(s.department_id, []);
      groups.get(s.department_id).push(s);
    });
    const deptLabel = (id) => (deptById.get(id) || {}).name || "Department #" + id;
    [...groups.keys()].sort((a, b) => deptLabel(a).localeCompare(deptLabel(b))).forEach((id) => {
      const group = el("optgroup");
      group.label = deptLabel(id);
      groups.get(id).forEach((s) => group.appendChild(option(String(s.id), s.name)));
      select.appendChild(group);
    });
    select.value = u.section_id != null && sectionById.has(u.section_id) ? String(u.section_id) : "";
    cell.append(select, button("Save section", () => {
      if (select.value === "" || Number(select.value) === u.section_id) {
        show(select.value === "" ? "Choose a section first." : u.name + " is already in that section.", "error");
        return;
      }
      saveSection(u, Number(select.value));
    }, true));
    return cell;
  }

  async function saveSection(u, sectionId) {
    show("Saving…");
    try {
      await NUML.api("/api/admin/users/" + u.id, { method: "PUT", body: { section_id: sectionId } });
    } catch (err) {
      show(err.message, "error");
      return;
    }
    const name = (sectionById.get(sectionId) || {}).name || "section #" + sectionId;
    if (!(await search())) {
      show("Saved, but the list could not be refreshed: " + $("stMsg").textContent, "error");
      return;
    }
    show(u.name + " is now in " + name + ".", "ok");
  }

  async function saveRoll(u, value) {
    if (value !== null && !/^[a-z]{2,4}-\d{6,8}$/.test(value)) {   // Identifiers::ROLL_NUMBER_PATTERN
      show("A roll number looks like se-9244330.", "error");
      return;
    }
    show("Saving…");
    try {
      await NUML.api("/api/admin/users/" + u.id, { method: "PUT", body: { roll_number: value } });
    } catch (err) {
      show(err.message, "error");   // 409: "That roll number belongs to another account"
      return;
    }
    if (!(await search())) {   // saved, but the list didn't refresh: keep both facts on screen
      show("Saved, but the list could not be refreshed: " + $("stMsg").textContent, "error");
      return;
    }
    show(value ? "Roll number of " + u.name + " is now " + value + "." : "Roll number freed from " + u.name + "'s account.", "ok");
  }

  async function setPassword(u, input) {
    const pw = input.value;
    if (pw.length < MIN_PASSWORD || new TextEncoder().encode(pw).length > 72) {
      show("The password needs 8 to 72 characters.", "error");
      input.focus();
      return;
    }
    show("Saving…");
    try {
      await NUML.api("/api/admin/users/" + u.id, { method: "PUT", body: { password: pw } });
    } catch (err) {
      show(err.message, "error");
      return;
    }
    input.value = "";
    show("New password set for " + u.name + ". Any old session of theirs has ended; tell them the password in person.", "ok");
  }

  $("stForm").addEventListener("submit", search);
  $("stDept").addEventListener("change", () => search());

  loadLookups().then(() => search());
})();
