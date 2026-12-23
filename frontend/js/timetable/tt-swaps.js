/* ==========================================================================
   tt-swaps.js  -  swaps.html (teacher, HOD, coordinator: whoever teaches).

   Why "swap with another class" and not "pick any new day/time/room":
   the backend's swap is an EXCHANGE. POST /api/swap-requests takes
   {entry_id, target_entry_id, reason}; on approval the two entries trade
   day/start/end and each keeps its own room (swap_service.approve_swap).
   A free-form day/time/room form would send data the API cannot accept.

   The flow (web_hod.docx R33-R36, R52; answers of 18 Dec Q4, Q6): the other
   class's teacher accepts or declines under "Requests to you"
     GET  /api/swap-requests?scope=to_me
     POST /api/swap-requests/{id}/accept | /decline {note}
   then the coordinator (the HOD for a swap the coordinator is part of)
   decides on swap-approvals.html. "My requests" is ?scope=mine.

   Why the target list is split into "no clash" and "would clash": a swap
   moves each class into the other's time, and in a full timetable both
   sections (and both rooms) are usually busy at the other time already.
   So most pairs clash. The page works out the clashes from the classes it
   has loaded, the same way the server does (ConflictChecker), and shows
   them as soon as a pair is chosen, instead of only after "Send request".
   The server still checks everything (other departments' rooms included).
   ========================================================================== */
(async function () {
  "use strict";

  const me = await TT.init({ allowed: ["teacher", "hod", "coordinator"] });
  if (!me) return;

  const form = document.getElementById("swapForm");
  const entrySel = document.getElementById("swapEntry");
  const targetSel = document.getElementById("swapTarget");
  const reasonInput = document.getElementById("swapReason");
  const preview = document.getElementById("swapPreview");
  const submitBtn = document.getElementById("swapSubmit");
  const formMsg = document.getElementById("swapMsg");
  const listMsg = document.getElementById("listMsg");
  const list = document.getElementById("swapList");
  const empty = document.getElementById("swapEmpty");
  const toMeMsg = document.getElementById("toMeMsg");
  const toMeList = document.getElementById("swapToMeList");
  const toMeEmpty = document.getElementById("swapToMeEmpty");

  if (me.teacher_id == null) {
    TT.showMsg(formMsg, "Your account is not linked to a teacher record yet, so you have no classes to swap. " + TT.unlinkedHelp(me), "error");
    submitBtn.disabled = true;
    return;
  }

  let names;
  let entryById = new Map();

  function option(value, text) {
    return TT.el("option", { text, attrs: { value: String(value) } });
  }

  /* Candidate targets: classes in the teacher's department when /me says
     which one it is, otherwise every class. The server re-checks clashes
     either way, so a wide list is safe, just longer. */
  async function loadEntries() {
    const query = { limit: 2000 };
    if (me.department_id != null) query.department_id = me.department_id;
    const [all, mine] = await Promise.all([
      window.TTApi.request("GET", "/api/timetable", { query }),
      window.TTApi.request("GET", "/api/timetable", { query: { teacher_id: me.teacher_id, limit: 2000 } })
    ]);
    entryById = new Map(all.concat(mine).map((e) => [e.id, e]));
    indexByDay();
    return { all: all.slice().sort(TT.byDayTime), mine: mine.slice().sort(TT.byDayTime) };
  }

  /* ---- Clash check (mirrors ConflictChecker::check on the server) ---- */
  const TYPES = ["teacher", "section", "room"];
  let entriesByDay = new Map();

  function indexByDay() {
    entriesByDay = new Map();
    entryById.forEach((e) => {
      if (!entriesByDay.has(e.day_of_week)) entriesByDay.set(e.day_of_week, []);
      entriesByDay.get(e.day_of_week).push(e);
    });
  }

  /* Overlap, not equality: 09-10 and 10-11 only touch. */
  function overlaps(a, b) {
    return a.day_of_week === b.day_of_week &&
      TT.hhmm(a.start_time) < TT.hhmm(b.end_time) && TT.hhmm(a.end_time) > TT.hhmm(b.start_time);
  }

  /* Every clash swapping a and b would cause: each class keeps its teacher,
     section and room but moves to the other's time. Returns
     [{type, moved, at, other}]: `moved` lands at `at`'s time where `other` already is. */
  function clashesFor(a, b) {
    const out = [];
    [[a, b], [b, a]].forEach(([moved, at]) => {
      (entriesByDay.get(at.day_of_week) || []).forEach((e) => {
        if (e.id === a.id || e.id === b.id || !overlaps(at, e)) return;
        TYPES.forEach((type) => {
          const key = type + "_id";
          if (moved[key] != null && e[key] === moved[key]) out.push({ type, moved, at, other: e });
        });
      });
    });
    // The two moved classes against each other (only when their times overlap).
    if (overlaps(a, b)) {
      TYPES.forEach((type) => {
        const key = type + "_id";
        if (a[key] != null && a[key] === b[key]) out.push({ type, moved: a, at: b, other: b });
      });
    }
    return out;
  }

  /* Pairs the server refuses outright (400), whatever the clashes, so they
     are left out of the list: two classes already at the same day and times
     (the swap would change nothing), and two sessions of one class (the same
     course for the same section and group). Mirrors SwapService::create. */
  function unswappable(a, b) {
    const sameSlot = a.day_of_week === b.day_of_week &&
      TT.hhmm(a.start_time) === TT.hhmm(b.start_time) && TT.hhmm(a.end_time) === TT.hhmm(b.end_time);
    const sameClass = a.section_id === b.section_id && a.course_id === b.course_id &&
      (a.group_label || null) === (b.group_label || null);
    return sameSlot || sameClass;
  }

  function slotText(e) {
    return e.day_of_week.slice(0, 3) + " " + TT.hhmm(e.start_time) + "–" + TT.hhmm(e.end_time);
  }

  function clashText(c) {
    const moved = names.courseCode(c.moved.course_id);
    const other = names.courseCode(c.other.course_id) + " (" + names.sectionLabel(c.other.section_id) + ")";
    const when = slotText(c.at);
    if (c.type === "section") {
      return names.sectionLabel(c.moved.section_id) + " already has " + other + " on " + when +
        ", the time " + moved + " would move to.";
    }
    if (c.type === "room") {
      return names.roomLabel(c.moved.room_id) + " is already used on " + when + " by " + other +
        ", so " + moved + " cannot move there.";
    }
    return names.teacherLabel(c.moved.teacher_id) + " already teaches " + other + " on " + when +
      ", the time " + moved + " would move to.";
  }

  function fillTargets(all) {
    const chosen = entryById.get(Number(entrySel.value));
    TT.clear(targetSel);
    if (!chosen) {
      targetSel.appendChild(option("", "Choose your class first"));
      return;
    }
    const free = [];
    const clashing = [];
    all.filter((e) => e.id !== chosen.id && !unswappable(chosen, e)).forEach((e) => {
      const n = clashesFor(chosen, e).length;
      const label = TT.entryLabel(e, names) + (e.teacher_id === me.teacher_id ? " (yours)" : "");
      (n ? clashing : free).push(option(e.id, n ? label + " — " + n + (n === 1 ? " clash" : " clashes") : label));
    });
    targetSel.appendChild(option("", free.length
      ? "Choose the class to trade times with (" + free.length + " with no clash)"
      : "No class can trade times with this one without a clash"));
    if (free.length) targetSel.appendChild(TT.el("optgroup", { attrs: { label: "No clash found" } }, free));
    if (clashing.length) targetSel.appendChild(TT.el("optgroup", { attrs: { label: "Would clash (cannot be approved)" } }, clashing));
  }

  /* Runs whenever either choice changes: clears the old message (it was about
     the previous pair) and shows this pair's clashes straight away. */
  function checkPair() {
    updatePreview();
    const a = entryById.get(Number(entrySel.value));
    const b = entryById.get(Number(targetSel.value));
    const clashes = a && b ? clashesFor(a, b) : [];
    submitBtn.disabled = clashes.length > 0;
    if (clashes.length) {
      TT.showMsg(formMsg, "This swap would clash, so it cannot be sent. Pick a class from \"No clash found\".",
        "error", clashes.map(clashText));
    } else {
      TT.showMsg(formMsg, "");
    }
  }

  /* A 409 from the server: say which class each clash is with, not just its id. */
  function showServerError(err) {
    const conflicts = err && err.detail && Array.isArray(err.detail.conflicts) ? err.detail.conflicts : null;
    if (!conflicts) { TT.showError(formMsg, err); return; }
    const kind = { teacher: "Teacher", section: "Section", room: "Room" };
    TT.showMsg(formMsg, (err && err.message) || "Something went wrong.", "error", conflicts.map((c) => {
      const e = entryById.get(c.entry_id);
      return e ? (kind[c.type] || c.type) + " clash with " + TT.entryLabel(e, names) : c.detail;
    }));
  }

  function updatePreview() {
    const a = entryById.get(Number(entrySel.value));
    const b = entryById.get(Number(targetSel.value));
    if (!a || !b) { preview.textContent = ""; return; }
    preview.textContent = "After approval: " + names.courseCode(a.course_id) + " moves to " +
      b.day_of_week + " " + TT.hhmm(b.start_time) + "–" + TT.hhmm(b.end_time) +
      " (room stays " + names.roomLabel(a.room_id) + "), and " + names.courseCode(b.course_id) +
      " moves to " + a.day_of_week + " " + TT.hhmm(a.start_time) + "–" + TT.hhmm(a.end_time) + ".";
  }

  function describeEntry(id) {
    const e = entryById.get(id);
    return e ? TT.entryLabel(e, names) : "Class #" + id + " (not in your department list)";
  }

  /* The other class's teacher, by name (the one who accepts or declines). */
  function otherTeacher(s) {
    const e = entryById.get(s.target_entry_id);
    return e && e.teacher_id != null ? names.teacherLabel(e.teacher_id) : null;
  }

  function stagePill(s, other) {
    const st = TT.swapStage(s, other);
    return TT.el("span", { className: "tt-status " + st.css, text: st.text });
  }

  function sentMessage(s) {
    if (s.stage === "awaiting_teacher") return "It waits for " + (otherTeacher(s) || "the other teacher") + " to accept.";
    return "It waits for " + (TT.DECIDER[s.decider] || "approval") + ".";
  }

  async function cancelRequest(swap, card) {
    const msg = card.querySelector(".form-msg");
    try {
      const updated = await window.TTApi.request("POST", "/api/swap-requests/" + swap.id + "/cancel");
      const fresh = swapCard(updated);
      card.replaceWith(fresh);
      TT.showMsg(fresh.querySelector(".form-msg"), "Request cancelled.", "ok");
    } catch (err) {
      TT.showError(msg, err);
    }
  }

  function swapCard(s) {
    const card = TT.el("article", { className: "paper-card" }, [
      stagePill(s, otherTeacher(s)),
      TT.el("h3", { text: "Request #" + s.id }),
      TT.el("p", { text: "From: " + describeEntry(s.entry_id) }),
      TT.el("p", { text: "To: " + describeEntry(s.target_entry_id) }),
      s.reason ? TT.el("p", { text: "Reason: " + s.reason }) : null,
      s.decision_note ? TT.el("p", { text: "Note: " + s.decision_note }) : null,
      TT.el("p", { text: "Sent " + TT.when(s.created_at) + (s.decided_at ? " · decided " + TT.when(s.decided_at) : "") }),
      TT.el("p", { className: "form-msg", attrs: { role: "alert" } })
    ]);
    if (s.status === "pending") {
      const btn = TT.el("button", { className: "btn dark", text: "Cancel request", attrs: { type: "button" } });
      btn.addEventListener("click", () => { btn.disabled = true; cancelRequest(s, card); });
      card.appendChild(TT.el("div", { className: "actions" }, [btn]));
    }
    return card;
  }

  /* ---- Requests to you: accept or decline (R52) ---------------------- */
  async function answer(s, card, accept) {
    const msg = card.querySelector(".form-msg");
    const note = card.querySelector("input") ? card.querySelector("input").value.trim() : "";
    card.querySelectorAll("button").forEach((b) => { b.disabled = true; });
    try {
      const updated = await window.TTApi.request("POST", "/api/swap-requests/" + s.id + (accept ? "/accept" : "/decline"),
        accept ? {} : { body: { note: note || null } });
      const fresh = toMeCard(updated);
      card.replaceWith(fresh);
      const decider = TT.DECIDER[updated.decider];
      TT.showMsg(fresh.querySelector(".form-msg"), accept
        ? "Accepted. It now waits for " + (decider ? decider + "'s approval" : "approval") + "."
        : "Declined. " + names.teacherLabel(s.requester_teacher_id) + " has been told.", "ok");
    } catch (err) {
      TT.showError(msg, err);
      card.querySelectorAll("button").forEach((b) => { b.disabled = false; });
      if (err.status === 409) await loadToMe();   // decided or cancelled meanwhile
    }
  }

  function toMeCard(s) {
    const card = TT.el("article", { className: "paper-card" }, [
      stagePill(s, "you"),
      TT.el("h3", { text: "Request #" + s.id + " from " + names.teacherLabel(s.requester_teacher_id) }),
      TT.el("p", { text: "Their class: " + describeEntry(s.entry_id) }),
      TT.el("p", { text: "Your class: " + describeEntry(s.target_entry_id) }),
      TT.el("p", { text: "If approved, your class moves to their time and theirs to yours; rooms stay." }),
      s.reason ? TT.el("p", { text: "Reason: " + s.reason }) : null,
      s.decision_note ? TT.el("p", { text: "Note: " + s.decision_note }) : null,
      TT.el("p", { text: "Sent " + TT.when(s.created_at) }),
      TT.el("p", { className: "form-msg", attrs: { role: "alert" } })
    ]);
    if (s.stage === "awaiting_teacher") {
      const noteId = "decline-note-" + s.id;
      const accept = TT.el("button", { className: "btn solid", text: "Accept", attrs: { type: "button" } });
      const decline = TT.el("button", { className: "btn dark", text: "Decline", attrs: { type: "button" } });
      accept.addEventListener("click", () => answer(s, card, true));
      decline.addEventListener("click", () => answer(s, card, false));
      card.appendChild(TT.el("label", { className: "tt-note-field", text: "Note if you decline (optional)", attrs: { for: noteId } }));
      card.appendChild(TT.el("input", { attrs: { type: "text", id: noteId, maxlength: "500" } }));
      card.appendChild(TT.el("div", { className: "actions" }, [accept, decline]));
    }
    return card;
  }

  async function loadToMe() {
    try {
      const swaps = await window.TTApi.request("GET", "/api/swap-requests", { query: { scope: "to_me" } });
      TT.clear(toMeList);
      swaps.forEach((s) => toMeList.appendChild(toMeCard(s)));
      toMeEmpty.hidden = swaps.length > 0;
      TT.showMsg(toMeMsg, "");
    } catch (err) {
      TT.showError(toMeMsg, err);
    }
  }

  async function loadRequests() {
    try {
      const swaps = await window.TTApi.request("GET", "/api/swap-requests", { query: { scope: "mine" } });
      TT.clear(list);
      swaps.forEach((s) => list.appendChild(swapCard(s)));
      empty.hidden = swaps.length > 0;
      TT.showMsg(listMsg, "");
    } catch (err) {
      TT.showError(listMsg, err);
    }
  }

  let entries;
  try {
    names = await TT.loadNames();
    entries = await loadEntries();
  } catch (err) {
    TT.showError(formMsg, err);
    submitBtn.disabled = true;
    return;
  }

  entrySel.appendChild(option("", entries.mine.length ? "Choose one of your classes" : "You have no classes this term"));
  entries.mine.forEach((e) => entrySel.appendChild(option(e.id, TT.entryLabel(e, names))));
  fillTargets(entries.all);

  entrySel.addEventListener("change", () => { fillTargets(entries.all); checkPair(); });
  targetSel.addEventListener("change", checkPair);

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const entryId = Number(entrySel.value);
    const targetId = Number(targetSel.value);
    if (!entryId || !targetId) {
      TT.showMsg(formMsg, "Choose your class and the class to swap with.", "error");
      return;
    }
    submitBtn.disabled = true;
    TT.showMsg(formMsg, "Checking for clashes…");
    try {
      const created = await window.TTApi.request("POST", "/api/swap-requests", {
        body: { entry_id: entryId, target_entry_id: targetId, reason: reasonInput.value.trim() || null }
      });
      const warnings = (created.warnings || []).map((w) => "Warning: " + w.detail);
      TT.showMsg(formMsg, "Request #" + created.id + " sent. " + sentMessage(created), "ok", warnings);
      form.reset();
      fillTargets(entries.all);
      updatePreview();
      await loadRequests();
    } catch (err) {
      // 409 carries {message, conflicts}: clashes this page could not see
      // (another department's class in the same room, say).
      showServerError(err);
    } finally {
      submitBtn.disabled = false;
    }
  });

  await Promise.all([loadToMe(), loadRequests()]);
})();
