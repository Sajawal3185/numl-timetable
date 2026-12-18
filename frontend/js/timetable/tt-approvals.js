
/* ==========================================================================
   tt-approvals.js - swap-approvals.html (coordinator, hod, admin).

   GET /api/swap-requests?scope=to_decide: the pending requests this person
   may decide (SwapService::canDecide):
     coordinator -> their department's, unless the coordinator is part of it
     hod         -> their department's that the coordinator IS part of (Q6,
                    web_hod.docx answers of 18 Dec); never their own
     admin       -> all pending requests
   A request still waiting for the other class's teacher (stage
   awaiting_teacher, R35) can be rejected but not approved yet (Q4c).

   The pending count is calculated directly from the cards currently shown.
   It updates immediately after each successful approve/reject decision.

   Reject needs a note (SwapReject.note is required and non-blank), so the
   Reject button asks for one before calling the API. Approve's note is
   optional.

   Decided cards stay on screen with their new status until Reload list is
   clicked. The summary count reflects only cards still marked as pending.

   Makeup requests (R53; Q6, Q11): GET /api/makeup/requests?scope=to_decide,
   POST /api/makeup/{id}/approve | /reject {note}. The coordinator decides a
   teacher's (and the HOD's), the HOD the coordinator's own, an admin any.
   ========================================================================== */
(async function () {
  "use strict";

  const me = await TT.init({ allowed: ["hod", "coordinator", "admin"] });
  if (!me) return;

  const summary = document.getElementById("apprSummary");
  const pageMsg = document.getElementById("apprMsg");
  const list = document.getElementById("apprList");
  const empty = document.getElementById("apprEmpty");

  let names;
  let entryById = new Map();
  let loadFailed = false;
  let decisionVersion = 0;

  function describeEntry(id) {
    const e = entryById.get(id);
    return e ? TT.entryLabel(e, names) : "Class #" + id;
  }

  function renderSummary() {
    if (loadFailed) return;

    const pendingCount = list.querySelectorAll(".tt-status.pending").length;

    summary.textContent =
      pendingCount + " pending request" +
      (pendingCount === 1 ? "" : "s") +
      (me.role === "hod"
        ? " that the coordinator is part of: as HOD you decide only these."
        : me.role === "coordinator"
          ? " in your department."
          : " across all departments.");

    empty.hidden = pendingCount > 0;
  }

  async function decide(swap, card, approve) {
    const noteInput = card.querySelector("input");
    const msg = card.querySelector(".form-msg");
    const note = noteInput.value.trim();

    if (!approve && !note) {
      TT.showMsg(msg, "Write a note explaining the rejection first.", "error");
      noteInput.focus();
      return;
    }

    card.querySelectorAll("button").forEach((b) => {
      b.disabled = true;
    });

    try {
      const updated = await window.TTApi.request(
        "POST",
        "/api/swap-requests/" + swap.id +
          (approve ? "/approve" : "/reject"),
        {
          body: { note: note || null }
        }
      );

      decisionVersion++;

      if (card.isConnected) {
        const fresh = requestCard(updated);
        card.replaceWith(fresh);

        TT.showMsg(
          fresh.querySelector(".form-msg"),
          approve
            ? "Approved. Both classes now have their new times."
            : "Rejected. The teacher has been notified.",
          "ok"
        );

        renderSummary();
      } else {
        const loaded = await load();

        TT.showMsg(
          pageMsg,
          loaded
            ? (approve
                ? "Request approved successfully."
                : "Request rejected successfully.")
            : (approve
                ? "Request approved, but the list could not be refreshed."
                : "Request rejected, but the list could not be refreshed."),
          loaded ? "ok" : "error"
        );
      }
    } catch (err) {
      // A plain-string 409 detail: the request changed meanwhile (decided by
      // someone else, or the other teacher's answer no longer counts). A clash
      // 409 has an object detail, so it stays on the card.
      if (err.status === 409 && typeof err.detail === "string") {
        const loaded = await load();

        TT.showMsg(
          pageMsg,
          err.detail + (loaded
            ? ". The list has been refreshed."
            : ". The list could not be refreshed."),
          "error"
        );
      } else {
        TT.showError(msg, err);

        card.querySelectorAll("button").forEach((b) => {
          b.disabled = false;
        });
      }
    }
  }

  function requestCard(s) {
    const target = entryById.get(s.target_entry_id);
    const stage = TT.swapStage(s, target && target.teacher_id != null ? names.teacherLabel(target.teacher_id) : null);
    const card = TT.el("article", { className: "paper-card" }, [
      TT.el("span", {
        className: "tt-status " + stage.css,
        text: stage.text
      }),
      TT.el("h3", { text: "Request #" + s.id }),
      TT.el("p", {
        text: "Requested by: " + names.teacherLabel(s.requester_teacher_id)
      }),
      TT.el("p", { text: "Class: " + describeEntry(s.entry_id) }),
      TT.el("p", { text: "Swap with: " + describeEntry(s.target_entry_id) }),
      s.reason
        ? TT.el("p", { text: "Reason: " + s.reason })
        : null,
      s.decision_note
        ? TT.el("p", { text: "Decision note: " + s.decision_note })
        : null,
      TT.el("p", { text: "Sent " + TT.when(s.created_at) }),
      TT.el("p", {
        className: "form-msg",
        attrs: { role: "alert" }
      })
    ]);

    if (s.status === "pending") {
      const noteId = "note-" + s.id;

      const input = TT.el("input", {
        attrs: {
          type: "text",
          id: noteId,
          maxlength: "500",
          placeholder: "Note (required to reject)"
        }
      });

      const approveBtn = TT.el("button", {
        className: "btn solid",
        text: "Approve",
        attrs: { type: "button" }
      });

      const rejectBtn = TT.el("button", {
        className: "btn dark",
        text: "Reject",
        attrs: { type: "button" }
      });

      if (s.stage === "awaiting_teacher") {
        // R35: not before the other teacher accepts; rejecting is fine (Q4c)
        approveBtn.disabled = true;
        approveBtn.title = stage.text + " first.";
        card.appendChild(TT.el("p", { className: "tt-hint", text: "Approve opens once the other teacher accepts. You can reject it now." }));
      }
      approveBtn.addEventListener("click", () => decide(s, card, true));
      rejectBtn.addEventListener("click", () => decide(s, card, false));

      card.appendChild(TT.el("label", {
        className: "tt-note-field",
        text: "Note",
        attrs: { for: noteId }
      }));

      card.appendChild(input);

      card.appendChild(TT.el("div", {
        className: "actions"
      }, [approveBtn, rejectBtn]));
    }

    return card;
  }

  async function load() {
    loadFailed = true;
    summary.textContent = "Loading pending requests…";

    const versionAtStart = decisionVersion;

    try {
      const [swaps, entries] = await Promise.all([
        window.TTApi.request("GET", "/api/swap-requests", { query: { scope: "to_decide" } }),
        window.TTApi.request("GET", "/api/timetable", {
          query: { limit: 2000 }
        })
      ]);

      // If a decision completed while this reload was running,
      // fetch the latest list again instead of displaying stale data.
      if (versionAtStart !== decisionVersion) {
        return await load();
      }

      entryById = new Map(entries.map((e) => [e.id, e]));

      TT.clear(list);
      swaps.forEach((s) => {
        list.appendChild(requestCard(s));
      });

      loadFailed = false;
      renderSummary();

      TT.showMsg(pageMsg, "");
      return true;
    } catch (err) {
      loadFailed = true;
      summary.textContent = "The list could not be loaded.";
      TT.showError(pageMsg, err);
      return false;
    }
  }

  try {
    names = await TT.loadNames();
  } catch (err) {
    TT.showError(pageMsg, err);
    return;
  }

  /* ---- Makeup requests (R53) ------------------------------------------ */
  const mkList = document.getElementById("mkReqList");
  const mkEmpty = document.getElementById("mkReqEmpty");
  const mkMsg = document.getElementById("mkReqMsg");

  async function decideMakeup(m, card, approve) {
    const msg = card.querySelector(".form-msg");
    const note = card.querySelector("input").value.trim();
    if (!approve && !note) {
      TT.showMsg(msg, "Write a note explaining the rejection first.", "error");
      card.querySelector("input").focus();
      return;
    }
    card.querySelectorAll("button").forEach((b) => { b.disabled = true; });
    try {
      await window.TTApi.request("POST", "/api/makeup/" + m.id + (approve ? "/approve" : "/reject"),
        approve ? {} : { body: { note } });
      card.querySelector(".actions").remove();
      card.querySelector("input").remove();
      card.querySelector(".tt-note-field").remove();
      TT.showMsg(msg, approve ? "Approved. The teacher and the section's students have been told."
        : "Rejected. The teacher has been told.", "ok");
    } catch (err) {
      TT.showError(msg, err);   // 409: taken meanwhile, or already decided
      card.querySelectorAll("button").forEach((b) => { b.disabled = false; });
    }
  }

  function makeupCard(m) {
    const noteId = "mk-note-" + m.id;
    const approveBtn = TT.el("button", { className: "btn solid", text: "Approve", attrs: { type: "button" } });
    const rejectBtn = TT.el("button", { className: "btn dark", text: "Reject", attrs: { type: "button" } });
    const card = TT.el("article", { className: "paper-card" }, [
      TT.el("span", { className: "tt-status pending", text: "Requested" }),
      TT.el("h3", { text: names.courseLabel(m.course_id) + " · " + names.teacherLabel(m.teacher_id) }),
      TT.el("p", { text: m.day_of_week + " " + TT.hhmm(m.start_time) + "–" + TT.hhmm(m.end_time) + (m.class_date ? " · " + m.class_date : "") }),
      TT.el("p", { text: names.sectionLabel(m.section_id) + " · Room " + names.roomLabel(m.room_id) }),
      m.reason ? TT.el("p", { text: "Reason: " + m.reason }) : null,
      TT.el("label", { className: "tt-note-field", text: "Note", attrs: { for: noteId } }),
      TT.el("input", { attrs: { type: "text", id: noteId, maxlength: "500", placeholder: "Note (required to reject)" } }),
      TT.el("div", { className: "actions" }, [approveBtn, rejectBtn]),
      TT.el("p", { className: "form-msg", attrs: { role: "alert" } })
    ]);
    approveBtn.addEventListener("click", () => decideMakeup(m, card, true));
    rejectBtn.addEventListener("click", () => decideMakeup(m, card, false));
    return card;
  }

  async function loadMakeups() {
    if (window.TTApi.isMock) {   // Q13: mock mode books makeups at once, nothing to decide
      mkEmpty.hidden = false;
      return;
    }
    try {
      const rows = await window.TTApi.request("GET", "/api/makeup/requests", { query: { scope: "to_decide" } });
      TT.clear(mkList);
      rows.forEach((m) => mkList.appendChild(makeupCard(m)));
      mkEmpty.hidden = rows.length > 0;
      TT.showMsg(mkMsg, "");
    } catch (err) {
      TT.showError(mkMsg, err);
    }
  }

  document.getElementById("apprReload").addEventListener("click", () => Promise.all([load(), loadMakeups()]));

  await Promise.all([load(), loadMakeups()]);
})();
