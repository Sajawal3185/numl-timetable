
/* ==========================================================================
   tt-approvals.js - swap-approvals.html (hod, coordinator, admin).

   GET /api/swap-requests scopes the list on the server:
     hod         -> pending requests from the HOD's department
     coordinator -> pending requests from the coordinator's department
     admin       -> all pending requests

   Pending count is calculated from the cards currently displayed.
   It updates immediately after each successful approve/reject decision.

   Reject requires a non-empty note.
   Approve note is optional.

   Decided cards remain visible with their updated status until reload.
   ========================================================================== */

(async function () {
  "use strict";

  const me = await TT.init({
    allowed: ["hod", "coordinator", "admin"]
  });

  if (!me) return;

  const summary = document.getElementById("apprSummary");
  const pageMsg = document.getElementById("apprMsg");
  const list = document.getElementById("apprList");
  const empty = document.getElementById("apprEmpty");
  const reloadBtn = document.getElementById("apprReload");

  let names;
  let entryById = new Map();
  let loadFailed = false;
  let decisionVersion = 0;

  function describeEntry(id) {
    const entry = entryById.get(id);
    return entry ? TT.entryLabel(entry, names) : "Class #" + id;
  }

  function renderSummary() {
    if (loadFailed) return;

    const pendingCount =
      list.querySelectorAll(".tt-status.pending").length;

    summary.textContent =
      pendingCount + " pending request" +
      (pendingCount === 1 ? "" : "s") +
      (
        me.role === "admin"
          ? " across all departments."
          : " in your department."
      );

    empty.hidden = pendingCount > 0;
  }

  async function decide(swap, card, approve) {
    const noteInput = card.querySelector("input");
    const msg = card.querySelector(".form-msg");
    const note = noteInput.value.trim();

    if (!approve && !note) {
      TT.showMsg(
        msg,
        "Write a note explaining the rejection first.",
        "error"
      );

      noteInput.focus();
      return;
    }

    card.querySelectorAll("button").forEach((button) => {
      button.disabled = true;
    });

    try {
      const updated = await window.TTApi.request(
        "POST",
        "/api/swap-requests/" + swap.id +
          (approve ? "/approve" : "/reject"),
        {
          body: {
            note: note || null
          }
        }
      );

      decisionVersion++;

      if (card.isConnected) {
        const freshCard = requestCard(updated);
        card.replaceWith(freshCard);

        TT.showMsg(
          freshCard.querySelector(".form-msg"),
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
            ? (
                approve
                  ? "Request approved successfully."
                  : "Request rejected successfully."
              )
            : (
                approve
                  ? "Request approved, but the list could not be refreshed."
                  : "Request rejected, but the list could not be refreshed."
              ),
          loaded ? "ok" : "error"
        );
      }
    } catch (err) {
      if (err.status === 409 && typeof err.detail === "string") {
        const loaded = await load();

        TT.showMsg(
          pageMsg,
          loaded
            ? "This request was already decided. The list has been refreshed."
            : "This request was already decided, but the list could not be refreshed.",
          "error"
        );
      } else {
        TT.showError(msg, err);

        card.querySelectorAll("button").forEach((button) => {
          button.disabled = false;
        });
      }
    }
  }

  function requestCard(s) {
    const card = TT.el("article", {
      className: "paper-card"
    }, [
      TT.el("span", {
        className: "tt-status " + s.status,
        text: s.status
      }),

      TT.el("h3", {
        text: "Request #" + s.id
      }),

      TT.el("p", {
        text: "Requested by: " +
          names.teacherLabel(s.requester_teacher_id)
      }),

      TT.el("p", {
        text: "Class: " + describeEntry(s.entry_id)
      }),

      TT.el("p", {
        text: "Swap with: " + describeEntry(s.target_entry_id)
      }),

      s.reason
        ? TT.el("p", {
            text: "Reason: " + s.reason
          })
        : null,

      s.decision_note
        ? TT.el("p", {
            text: "Decision note: " + s.decision_note
          })
        : null,

      TT.el("p", {
        text: "Sent " + TT.when(s.created_at)
      }),

      TT.el("p", {
        className: "form-msg",
        attrs: {
          role: "alert"
        }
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
        attrs: {
          type: "button"
        }
      });

      const rejectBtn = TT.el("button", {
        className: "btn dark",
        text: "Reject",
        attrs: {
          type: "button"
        }
      });

      approveBtn.addEventListener("click", () => {
        decide(s, card, true);
      });

      rejectBtn.addEventListener("click", () => {
        decide(s, card, false);
      });

      card.appendChild(
        TT.el("label", {
          className: "tt-note-field",
          text: "Note",
          attrs: {
            for: noteId
          }
        })
      );

      card.appendChild(input);

      card.appendChild(
        TT.el("div", {
          className: "actions"
        }, [
          approveBtn,
          rejectBtn
        ])
      );
    }

    return card;
  }

  async function load() {
    loadFailed = true;
    summary.textContent = "Loading pending requests…";

    const versionAtStart = decisionVersion;

    try {
      const [swaps, entries] = await Promise.all([
        window.TTApi.request(
          "GET",
          "/api/swap-requests"
        ),

        window.TTApi.request(
          "GET",
          "/api/timetable",
          {
            query: {
              limit: 2000
            }
          }
        )
      ]);

      // Prevent an older reload from overwriting a newer decision.
      if (versionAtStart !== decisionVersion) {
        return await load();
      }

      entryById = new Map(
        entries.map((entry) => [entry.id, entry])
      );

      TT.clear(list);

      swaps.forEach((swap) => {
        list.appendChild(requestCard(swap));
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

  reloadBtn.addEventListener("click", load);

  await load();
})();
