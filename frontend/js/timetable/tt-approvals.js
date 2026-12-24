
/* ==========================================================================
   tt-approvals.js - swap-approvals.html: swap, makeup and teacher
   exemption approvals. Roles: coordinator, HOD, admin.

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

   Exemption requests: GET /api/teacher-exemption-requests?scope=to_decide,
   POST .../{id}/approve | /reject {decision_note}. Same rule: the coordinator
   decides a teacher's, the HOD only the coordinator's own, an admin any.
   ========================================================================== */

(async function () {
  "use strict";

  const me = await TT.init({ allowed: ["hod", "coordinator", "admin"] });
  if (!me) return;

  // The HOD decides only the coordinator's requests, so their page says
  // "coordinator" where the coordinator's and the admin's say "teacher".
  const isHod = me.role === "hod";
  const person = isHod ? "coordinator" : "teacher";
  if (isHod) {
    document.getElementById("apprIntro").textContent =
      "The coordinator's swap, makeup and exemption requests. For a swap, the other person accepts first; approving updates the timetable.";
    document.getElementById("mkReqIntro").textContent =
      "The coordinator asking for a makeup class. Approving books the room and tells the coordinator and the section's students.";
    document.getElementById("exemptApprWho").textContent = person;
  }

  // Existing Swap Approval elements
  const summary = document.getElementById("apprSummary");
  const pageMsg = document.getElementById("apprMsg");
  const list = document.getElementById("apprList");
  const empty = document.getElementById("apprEmpty");

  // New Exemption Approval elements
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
      pendingCount + " pending exemption request" +
      (pendingCount === 1 ? "" : "s") +
      (me.role === "hod"
        ? " from the coordinator: as HOD you decide only these."
        : me.role === "coordinator"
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

  // ---------------- NEW EXEMPTION APPROVALS ----------------

  async function decideExemption(request, card, approve) {
    const noteInput = card.querySelector("input");
    const msg = card.querySelector(".form-msg");
    const note = noteInput.value.trim();

    card.querySelectorAll("button").forEach((button) => {
      button.disabled = true;
    });

    try {
      await window.TTApi.request(
        "POST",
        "/api/teacher-exemption-requests/" + request.id +
          (approve ? "/approve" : "/reject"),
        {
          body: {
            decision_note: note || null
          }
        }
      );

      const updated = {
        ...request,
        status: approve ? "approved" : "rejected",
        decision_note: note || null
      };

      const fresh = exemptionCard(updated);
      card.replaceWith(fresh);

      TT.showMsg(
        fresh.querySelector(".form-msg"),
        approve
          ? "Exemption request approved. The class remains on the timetable."
          : "Exemption request rejected.",
        "ok"
      );

      renderExemptionSummary();
    } catch (err) {
      TT.showError(msg, err);

      card.querySelectorAll("button").forEach((button) => {
        button.disabled = false;
      });
    }
  }

  function exemptionCard(request) {
    const card = TT.el("article", { className: "paper-card" }, [
      TT.el("span", {
        className: "tt-status " + request.status,
        text: request.status
      }),
      TT.el("h3", {
        text: "Exemption Request #" + request.id
      }),
      TT.el("p", {
        text: (isHod ? "Coordinator: " : "Teacher: ") + (request.teacher || "Not available")
      }),
      TT.el("p", {
        text: "Class: " + describeEntry(request.timetable_entry_id)
      }),
      TT.el("p", {
        text: "Requested date: " + (request.class_date || "Not available")
      }),
      TT.el("p", {
        text: "Reason: " + (request.reason || "Not provided")
      }),
      request.decision_note
        ? TT.el("p", {
            text: "Decision note: " + request.decision_note
          })
        : null,
      TT.el("p", {
        className: "form-msg",
        attrs: { role: "alert" }
      })
    ]);

    if (request.status === "pending") {
      const noteId = "exemption-note-" + request.id;

      const input = TT.el("input", {
        attrs: {
          type: "text",
          id: noteId,
          maxlength: "2000",
          placeholder: "Optional decision note"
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

      approveBtn.addEventListener(
        "click",
        () => decideExemption(request, card, true)
      );

      rejectBtn.addEventListener(
        "click",
        () => decideExemption(request, card, false)
      );

      card.appendChild(TT.el("label", {
        className: "tt-note-field",
        text: "Decision note (optional)",
        attrs: { for: noteId }
      }));

      card.appendChild(input);

      card.appendChild(TT.el("div", {
        className: "actions"
      }, [approveBtn, rejectBtn]));
    }

    return card;
  }

  async function loadExemptions() {
    exemptionSummary.textContent = "Loading exemption requests…";

    try {
      const response = await window.TTApi.request(
        "GET",
        "/api/teacher-exemption-requests",
        { query: { scope: "to_decide" } }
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
        "Exemption requests could not be loaded.";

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
      loadExemptions()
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
