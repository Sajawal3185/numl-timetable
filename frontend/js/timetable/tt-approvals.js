
/* ==========================================================================
   tt-approvals.js
   Swap approvals + Teacher exemption approvals
   Roles: HOD, Coordinator, Admin
   ========================================================================== */

(async function () {
  "use strict";

  const me = await TT.init({ allowed: ["hod", "coordinator", "admin"] });
  if (!me) return;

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
      (me.role === "hod" || me.role === "coordinator"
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
      (me.role === "hod" || me.role === "coordinator"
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
            : "Rejected. The teacher has been notified.",
          "ok"
        );

        renderSwapSummary();
      } else {
        await loadSwaps();
      }
    } catch (err) {
      if (err.status === 409 && typeof err.detail === "string") {
        await loadSwaps();
        TT.showMsg(
          pageMsg,
          "This request was already decided. The list has been refreshed.",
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

  function swapCard(s) {
    const card = TT.el("article", { className: "paper-card" }, [
      TT.el("span", {
        className: "tt-status " + s.status,
        text: s.status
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
        "/api/swap-requests"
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
        text: "Teacher: " + (request.teacher || "Not available")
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

  document.getElementById("apprReload").addEventListener("click", async () => {
    await load();
  });

  await load();
})();
