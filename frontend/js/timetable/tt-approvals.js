
/* ==========================================================================
   tt-approvals.js - swap-approvals.html: swap, makeup and class
   change requests to decide. Roles: coordinator, HOD, admin.

   Swaps: GET /api/swap-requests?scope=to_decide, the pending requests this
   person may decide (SwapService::canDecide):
     coordinator -> their department's, unless the coordinator is part of it
     hod         -> their department's that the coordinator IS part of (Q6,
                    web_hod.docx answers of 18 Dec); never their own
     admin       -> all pending requests
   A request still waiting for the other class's teacher (stage
   awaiting_teacher, R35) can be rejected but not approved yet (Q4c).

   Makeup requests (R53; Q6, Q11): GET /api/makeup/requests?scope=to_decide,
   POST /api/makeup/{id}/approve | /reject {note}. The coordinator decides a
   teacher's (and the HOD's), the HOD the coordinator's own, an admin any.

   Class change requests: GET /api/teacher-exemption-requests (the URL is from
   when they were one-date exemptions). A teacher asks to move one of their
   classes for good. The coordinator (or an admin) accepts, which moves it, or
   rejects with a note. Each pending request carries `review`: what is in the way
   right now. The teacher never sees it; solving clashes is done here.
   ========================================================================== */

(async function () {
  "use strict";

  const me = await TT.init({ allowed: ["hod", "coordinator", "admin"] });
  if (!me) return;

  // The HOD deals with the coordinator only, never with teachers: their page
  // says "coordinator" where the others say "teacher", and has no class
  // change requests (the coordinator decides those).
  const isHod = me.role === "hod";
  const person = isHod ? "coordinator" : "teacher";
  if (isHod) {
    document.getElementById("apprIntro").textContent =
      "The coordinator's swap and makeup requests. For a swap, the other person accepts first; approving updates the timetable.";
    document.getElementById("mkReqIntro").textContent =
      "The coordinator asking for a makeup class. Approving books the room and tells the coordinator and the section's students.";
    document.getElementById("exemptApprCard").remove();
  }

  // Existing Swap Approval elements
  const summary = document.getElementById("apprSummary");
  const pageMsg = document.getElementById("apprMsg");
  const list = document.getElementById("apprList");
  const empty = document.getElementById("apprEmpty");

  // Class change request elements
  const exemptionSummary = document.getElementById("exemptApprSummary");
  const exemptionMsg = document.getElementById("exemptApprMsg");
  const exemptionList = document.getElementById("exemptApprList");
  const exemptionEmpty = document.getElementById("exemptApprEmpty");

  let names;
  let entryById = new Map();
  let decisionVersion = 0;

  function getArray(response) {
    if (Array.isArray(response)) return response;
    if (Array.isArray(response?.data)) return response.data;
    return [];
  }

  function describeEntry(id) {
    const e = entryById.get(Number(id));
    return e ? TT.entryLabel(e, names) : "Class #" + id;
  }

  function renderSwapSummary() {
    const pendingCount = list.querySelectorAll(".tt-status.pending").length;

    summary.textContent =
      pendingCount + " pending swap request" +
      (pendingCount === 1 ? "" : "s") +
      (me.role === "hod"
        ? " that the coordinator is part of: as HOD you decide only these."
        : me.role === "coordinator"
          ? " in your department."
          : " across all departments.");

    empty.hidden = pendingCount > 0;
  }

  function renderExemptionSummary() {
    const pendingCount =
      exemptionList.querySelectorAll(".tt-status.pending").length;

    exemptionSummary.textContent =
      pendingCount + " pending class change request" +
      (pendingCount === 1 ? "" : "s") +
      (me.role === "coordinator"
        ? " in your department."
        : " across all departments.");

    exemptionEmpty.hidden = pendingCount > 0;
  }

  // ---------------- EXISTING SWAP APPROVALS ----------------

  async function decideSwap(swap, card, approve) {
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
        const fresh = swapCard(updated);

        card.replaceWith(fresh);

        TT.showMsg(
          fresh.querySelector(".form-msg"),
          approve
            ? "Approved. Both classes now have their new times."
            : "Rejected. The " + person + " has been notified.",
          "ok"
        );

        renderSwapSummary();
      } else {
        await loadSwaps();
      }
    } catch (err) {
      // A plain-string 409 detail: the request changed meanwhile (decided by
      // someone else, or the other teacher's answer no longer counts). A clash
      // 409 has an object detail, so it stays on the card.
      if (err.status === 409 && typeof err.detail === "string") {
        await loadSwaps();
        TT.showMsg(pageMsg, err.detail + ". The list has been refreshed.", "error");
      } else {
        TT.showError(msg, err);
        card.querySelectorAll("button").forEach((b) => {
          b.disabled = false;
        });
      }
    }
  }

  function swapCard(s) {
    const target = entryById.get(Number(s.target_entry_id));
    const stage = TT.swapStage(s, target && target.teacher_id != null ? names.teacherLabel(target.teacher_id) : isHod ? "the other person" : null);
    const card = TT.el("article", { className: "paper-card" }, [
      TT.el("span", {
        className: "tt-status " + stage.css,
        text: stage.text
      }),
      TT.el("h3", { text: "Swap Request #" + s.id }),
      TT.el("p", {
        text: "Requested by: " + names.teacherLabel(s.requester_teacher_id)
      }),
      TT.el("p", { text: "Class: " + describeEntry(s.entry_id) }),
      TT.el("p", { text: "Swap with: " + describeEntry(s.target_entry_id) }),
      s.reason ? TT.el("p", { text: "Reason: " + s.reason }) : null,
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
      const noteId = "swap-note-" + s.id;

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
        card.appendChild(TT.el("p", { className: "tt-hint", text: "Approve opens once the other " + (isHod ? "person" : "teacher") + " accepts. You can reject it now." }));
      }
      approveBtn.addEventListener("click", () => decideSwap(s, card, true));
      rejectBtn.addEventListener("click", () => decideSwap(s, card, false));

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

  async function loadSwaps() {
    const versionAtStart = decisionVersion;
    summary.textContent = "Loading swap requests…";

    try {
      const swaps = await window.TTApi.request(
        "GET",
        "/api/swap-requests",
        { query: { scope: "to_decide" } }
      );

      if (versionAtStart !== decisionVersion) {
        return await loadSwaps();
      }

      TT.clear(list);

      getArray(swaps).forEach((s) => {
        list.appendChild(swapCard(s));
      });

      renderSwapSummary();
      TT.showMsg(pageMsg, "");
      return true;
    } catch (err) {
      summary.textContent = "Swap requests could not be loaded.";
      TT.showError(pageMsg, err);
      return false;
    }
  }

  // ---------------- CLASS CHANGE REQUESTS ----------------

  const slotText = (day, start, end) => day + " " + TT.hhmm(start) + "–" + TT.hhmm(end);

  async function decideExemption(request, card, accept) {
    const noteInput = card.querySelector("input");
    const roomSelect = card.querySelector("select");
    const msg = card.querySelector(".form-msg");
    const note = noteInput.value.trim();

    if (!accept && !note) {
      TT.showMsg(msg, "Write a note explaining the rejection first.", "error");
      noteInput.focus();
      return;
    }
    // Moving a live class makes an open draft out of date: the HOD can't approve
    // it any more. The coordinator should know that before, not find out later.
    const draftId = request.review && request.review.open_draft_id;
    if (accept && draftId && !window.confirm("Draft #" + draftId + " of this department's timetable is still open. " +
        "Moving this class changes the live timetable, so that draft can no longer be approved: " +
        "you would have to discard it and start again. Accept anyway?")) {
      return;
    }

    card.querySelectorAll("button").forEach((button) => { button.disabled = true; });

    const body = { decision_note: note || null };
    if (accept && roomSelect) body.room_id = Number(roomSelect.value);

    let updated;
    try {
      updated = await window.TTApi.request(
        "POST",
        "/api/teacher-exemption-requests/" + request.id + (accept ? "/approve" : "/reject"),
        { body }
      );
    } catch (err) {
      if (err.status === 409) {
        // The timetable or the request changed since this page loaded: show how things stand now.
        await loadExemptions();
        TT.showMsg(exemptionMsg, err.message + " The list has been refreshed.", "error");
      } else {
        TT.showError(msg, err);
        // Back to how the card was: Accept stays closed if something is in the way.
        card.replaceWith(exemptionCard(request, { note, message: msg }));
      }
      return;
    }

    if (accept) {
      // The class now sits in another slot, which can open or close the way for every other
      // request on this page: load them all again rather than show an old answer.
      // (A failed reload is not a failed accept: the class has moved, so say so either way.)
      await load().catch(() => {});
      TT.showMsg(exemptionMsg, "Accepted. " + updated.course_code + " for " + updated.section + " is now on " +
        slotText(updated.suggested_day, updated.suggested_start, updated.suggested_end) + " in " + (updated.room || "no room") +
        ". The teacher, the students and the HOD have been told.", "ok");
      return;
    }
    const fresh = exemptionCard(updated);
    card.replaceWith(fresh);
    TT.showMsg(fresh.querySelector(".form-msg"), "Rejected. The teacher has been told why.", "ok");
    renderExemptionSummary();
  }

  /* One request. `keep` puts back a note and an error after a failed try. */
  function exemptionCard(request, keep) {
    const review = request.review;
    const old = !request.suggested_day;   // from the old one-date form: nothing to move to
    const line = (text) => TT.el("p", { text });
    const card = TT.el("article", { className: "paper-card" }, [
      TT.el("span", {
        className: "tt-status " + request.status,
        text: request.status === "approved" ? "accepted" : request.status
      }),
      TT.el("h3", { text: "Class Change Request #" + request.id }),
      line("Teacher: " + (request.teacher || "Not available")),
      line("Class: " + (request.course_code || "removed from the timetable") + (request.section ? " · " + request.section : "") + (request.room ? " · " + request.room : "")),
      request.from_day ? line((request.status === "pending" ? "Now: " : "Was: ") + slotText(request.from_day, request.from_start, request.from_end)) : null,
      old ? line("Old request for one date: " + request.class_date + ". It cannot move the class.")
        : line("Wants: " + slotText(request.suggested_day, request.suggested_start, request.suggested_end)),
      line("Reason: " + (request.reason || "Not provided")),
      request.decision_note ? line("Decision note: " + request.decision_note) : null
    ]);

    if (request.status === "pending") {
      const noteId = "exemption-note-" + request.id;
      const roomId = "exemption-room-" + request.id;
      const acceptBtn = TT.el("button", { className: "btn solid", text: "Accept", attrs: { type: "button" } });
      const rejectBtn = TT.el("button", { className: "btn dark", text: "Reject", attrs: { type: "button" } });

      if (review && review.clash) {
        // The teacher or the students are busy then: no room can solve that.
        card.appendChild(TT.el("p", { className: "tt-clash", text: "Clash: " + review.clash + " Move that class first, or reject with a note." }));
      } else if (review && review.room_clash) {
        card.appendChild(TT.el("p", { className: "tt-clash", text: "Room taken: " + review.room_clash +
          (review.free_rooms.length ? " Choose a free room to accept." : " No other suitable room is free then.") }));
        if (review.free_rooms.length) {
          card.appendChild(TT.el("label", { className: "tt-note-field", text: "Free room", attrs: { for: roomId } }));
          const select = TT.el("select", { attrs: { id: roomId } }, [
            TT.el("option", { text: "Choose a room", attrs: { value: "" } }),
            ...review.free_rooms.map((r) => TT.el("option", {
              text: r.name + (r.capacity ? " (" + r.capacity + " seats)" : " (seats not set)"), attrs: { value: String(r.id) }
            }))
          ]);
          select.addEventListener("change", () => { acceptBtn.disabled = !select.value; });
          card.appendChild(select);
        }
      }
      // Closed while anything is in the way; choosing a free room opens it. The server checks again.
      acceptBtn.disabled = old || !review || Boolean(review.clash || review.room_clash);

      acceptBtn.addEventListener("click", () => decideExemption(request, card, true));
      rejectBtn.addEventListener("click", () => decideExemption(request, card, false));

      card.appendChild(TT.el("label", { className: "tt-note-field", text: "Note", attrs: { for: noteId } }));
      const input = TT.el("input", { attrs: { type: "text", id: noteId, maxlength: "2000", placeholder: "Note (required to reject)" } });
      if (keep) input.value = keep.note;
      card.appendChild(input);
      card.appendChild(TT.el("div", { className: "actions" }, [acceptBtn, rejectBtn]));
    }

    // The answer to a click shows under the buttons.
    card.appendChild(keep ? keep.message : TT.el("p", { className: "form-msg", attrs: { role: "alert" } }));
    return card;
  }

  async function loadExemptions() {
    exemptionSummary.textContent = "Loading class change requests…";

    try {
      const response = await window.TTApi.request(
        "GET",
        "/api/teacher-exemption-requests"
      );

      TT.clear(exemptionList);

      getArray(response).forEach((request) => {
        exemptionList.appendChild(exemptionCard(request));
      });

      renderExemptionSummary();
      TT.showMsg(exemptionMsg, "");
      return true;
    } catch (err) {
      exemptionSummary.textContent =
        "Class change requests could not be loaded.";

      TT.showError(exemptionMsg, err);
      return false;
    }
  }

  // ---------------- LOAD BOTH SECTIONS ----------------

  async function load() {
    const entriesResponse = await window.TTApi.request(
      "GET",
      "/api/timetable",
      {
        query: { limit: 2000 }
      }
    );

    const entries = getArray(entriesResponse);
    entryById = new Map(
      entries.map((entry) => [Number(entry.id), entry])
    );

    await Promise.all([
      loadSwaps(),
      isHod ? null : loadExemptions()
    ]);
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
      TT.showMsg(msg, approve ? "Approved. The " + person + " and the section's students have been told."
        : "Rejected. The " + person + " has been told.", "ok");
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

  document.getElementById("apprReload").addEventListener("click", async () => {
    await Promise.all([load(), loadMakeups()]);
  });

  await Promise.all([load(), loadMakeups()]);
})();
