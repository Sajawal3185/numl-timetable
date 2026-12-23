/* ==========================================================================
   tt-review.js  -  timetable-review.html (the HOD; an admin too, Q5).

   web_hod.docx R11, R12, R15, R49. The coordinator's draft waits here:
     GET  /api/timetable-drafts?status=pending   the HOD's department's (an admin: all)
     GET  /api/timetable-drafts/{id}             its classes, and added/changed/removed
     GET  /api/timetable?department_id=          live, to mark what changed
     POST /api/timetable-drafts/{id}/approve     it goes live
     POST /api/timetable-drafts/{id}/reject      {note}: back to the coordinator
   Approving can be refused (409): live changed since the draft was started
   (the coordinator starts again, Q3), or a class added by hand now clashes
   with another department's. The server's reason is shown as it is.
   ========================================================================== */
(async function () {
  "use strict";

  const me = await TT.init({ allowed: ["hod", "admin"] });
  if (!me) return;

  const el = TT.el;
  const api = window.TTApi;
  const $ = (id) => document.getElementById(id);
  const msg = (text, kind) => TT.showMsg($("trMsg"), text, kind);
  const decideMsg = (text, kind) => TT.showMsg($("trDecideMsg"), text, kind);
  const plural = (n, one, many) => n + " " + (n === 1 ? one : (many || one + "s"));

  function notice(text) {
    $("trNotice").hidden = false;
    $("trNotice").textContent = text;
  }
  // Q13: new pages need the real backend; mock mode gets the nav only.
  if (api.isMock) {
    notice("Demo mode: this page needs the real backend (drafts are not in the sample data). Set API_BASE in js/timetable/tt-config.js.");
    return;
  }
  if (me.role === "hod" && me.department_id == null) {
    notice("Your account has no department yet. Ask an admin to set it.");
    return;
  }

  let names = null;
  let draft = null;        // the one being reviewed, with .entries
  let live = new Map();    // live class id -> class, for "changed"
  const FIELDS = ["section_id", "course_id", "teacher_id", "room_id", "day_of_week", "start_time", "end_time"];

  const statusOf = (e) => {
    if (e.source_entry_id == null) return "added";
    const was = live.get(e.source_entry_id);
    return was && FIELDS.every((f) => String(was[f]) === String(e[f])) ? "same" : "changed";
  };
  const describe = (e) => names.courseCode(e.course_id) + " for " + names.sectionLabel(e.section_id) + " on " +
    e.day_of_week + " " + TT.hhmm(e.start_time) + "–" + TT.hhmm(e.end_time);

  async function loadList() {
    let list;
    try {
      [list, names] = await Promise.all([
        api.request("GET", "/api/timetable-drafts", { query: { status: "pending" } }),
        names || TT.loadNames()
      ]);
    } catch (err) {
      TT.showError($("trMsg"), err);
      return;
    }
    const box = $("trList");
    TT.clear(box);
    $("trEmpty").hidden = list.length > 0;
    list.forEach((d) => {
      const open = el("button", { className: "btn small solid", text: "Review", attrs: { type: "button" } });
      open.addEventListener("click", () => review(d.id));
      box.appendChild(el("article", { className: "paper-card", attrs: { "data-draft": String(d.id) } }, [
        el("h3", { text: d.department_code + " timetable · draft #" + d.id }),
        el("p", { text: "Sent by " + (d.submitted_by_name || "the coordinator") + (d.submitted_at ? " on " + TT.when(d.submitted_at) : "") +
          " · " + plural(d.entry_count, "class", "classes") }),
        open
      ]));
    });
    if (!list.length) $("trReview").hidden = true;
    if (list.length === 1 && !draft) review(list[0].id);   // the HOD's one department: open it
  }

  async function review(id) {
    msg("Loading draft #" + id + "…");
    try {
      draft = await api.request("GET", "/api/timetable-drafts/" + id);
      const rows = await api.request("GET", "/api/timetable", { query: { department_id: draft.department_id, limit: 2000 } });
      live = new Map(rows.map((r) => [r.id, r]));
    } catch (err) {
      TT.showError($("trMsg"), err);
      return;
    }
    msg("");
    $("trReview").hidden = false;
    $("trReviewTitle").textContent = draft.department_code + " timetable · draft #" + draft.id;
    const c = draft.changes;
    $("trChanges").textContent = "Against the live timetable: " + plural(c.added, "class", "classes") + " added, " +
      c.changed + " changed, " + c.removed + " removed" + (draft.replaces ? ". It replaces the whole timetable: sections, courses, " +
      "teachers and rooms it no longer uses are removed when you approve it." : ".");
    const sectionIds = Array.from(new Set(draft.entries.map((e) => e.section_id)));
    const opts = [el("option", { text: "All sections", attrs: { value: "" } })].concat(sectionIds
      .map((sid) => ({ sid, name: names.sectionLabel(sid) })).sort((a, b) => a.name.localeCompare(b.name))
      .map((s) => el("option", { text: s.name, attrs: { value: String(s.sid) } })));
    TT.clear($("trSection"));
    opts.forEach((o) => $("trSection").appendChild(o));
    $("trNote").value = "";
    decideMsg("");
    render();
  }

  function render() {
    const one = $("trSection").value;
    const only = $("trOnlyChanged").checked;
    const shown = draft.entries.filter((e) => (!one || String(e.section_id) === one) && (!only || statusOf(e) !== "same")).sort(TT.byDayTime);
    const week = $("trWeek");
    TT.clear(week);
    TT.DAYS.forEach((day) => {
      const today = shown.filter((e) => e.day_of_week === day);
      const col = el("section", { className: "tt-day", attrs: { "aria-label": day } }, [el("h2", { text: day })]);
      if (!today.length) col.appendChild(el("p", { className: "tt-free", text: "No classes" }));
      today.forEach((e) => {
        const st = statusOf(e);
        col.appendChild(el("article", { className: "tt-class" + (st === "same" ? "" : " tr-" + st), attrs: { "data-entry": String(e.id) } }, [
          el("span", { className: "tt-time", text: TT.hhmm(e.start_time) + " – " + TT.hhmm(e.end_time) }),
          el("strong", { text: names.courseLabel(e.course_id) }),
          one ? null : el("span", { text: names.sectionLabel(e.section_id) }),
          e.group_label ? el("span", { className: "tt-tag", text: e.group_label }) : null,
          el("span", { text: names.teacherLabel(e.teacher_id) }),
          el("span", { text: "Room: " + names.roomLabel(e.room_id) }),
          st === "same" ? null : el("span", { className: "tt-tag", text: st === "added" ? "Added" : "Changed" })
        ]));
      });
      week.appendChild(col);
    });
    // what the draft drops from live
    const kept = new Set(draft.entries.map((e) => e.source_entry_id).filter((x) => x != null));
    const removed = Array.from(live.values()).filter((e) => !kept.has(e.id) && (!one || String(e.section_id) === one));
    $("trRemovedBox").hidden = !removed.length;
    TT.clear($("trRemoved"));
    removed.sort(TT.byDayTime).forEach((e) => $("trRemoved").appendChild(el("li", { text: describe(e) })));
    $("trSummary").textContent = (one ? names.sectionLabel(Number(one)) : "All sections") + ": " +
      plural(shown.length, "class", "classes") + (only ? " that changed" : " a week") + " in the draft.";
  }

  $("trSection").addEventListener("change", render);
  $("trOnlyChanged").addEventListener("change", render);

  async function decide(action) {
    const note = $("trNote").value.trim();
    if (action === "reject" && !note) {
      decideMsg("Write a note for the coordinator: it says what to change.", "error");
      $("trNote").focus();
      return;
    }
    if (action === "approve" && !window.confirm("Approve draft #" + draft.id + "? It becomes the live " + draft.department_code +
      " timetable at once, and the teachers and students whose classes change are told.")) return;
    $("trApprove").disabled = $("trReject").disabled = true;
    decideMsg(action === "approve" ? "Approving…" : "Rejecting…");
    const id = draft.id;
    const code = draft.department_code;
    try {
      await api.request("POST", "/api/timetable-drafts/" + id + "/" + action, action === "reject" ? { body: { note } } : {});
    } catch (err) {
      TT.showError($("trDecideMsg"), err);   // a clash's conflicts are listed under the message
      return;
    } finally {
      $("trApprove").disabled = $("trReject").disabled = false;
    }
    draft = null;
    $("trReview").hidden = true;
    await loadList();
    msg(action === "approve"
      ? "Approved. Draft #" + id + " is now the live " + code + " timetable; the coordinator, and the teachers and students whose classes changed, are told."
      : "Rejected. Draft #" + id + " went back to the coordinator with your note.", "ok");
  }

  $("trApprove").addEventListener("click", () => decide("approve"));
  $("trReject").addEventListener("click", () => decide("reject"));
  $("trDecide").addEventListener("submit", (e) => e.preventDefault());
  $("trFilters").addEventListener("submit", (e) => e.preventDefault());

  loadList();
})();
