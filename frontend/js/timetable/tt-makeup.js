/* ==========================================================================
   tt-makeup.js  -  makeup.html (teacher, hod, coordinator).

   1. "Section and course" comes from the teacher's own timetable, because
      POST /api/makeup/find-slots needs section_id + course_id + teacher_id,
      and a teacher may only book for sections they teach.
   2. find-slots returns clash-free (day, start, end) slots, each with a
      recommended room and fallback rooms. The room list per slot is a
      <select> so the teacher can take a fallback.
   3. Request -> POST /api/makeup. Your own makeup is a REQUEST (web_hod.docx
      R37, R38; answers of 18 Dec Q11, Q6): it holds no room until the
      coordinator approves it (the HOD, for the coordinator's own), on
      swap-approvals.html. The server checks clashes now and again on
      approval, and answers 409 with the reason, shown on that slot.
   4. "My makeup classes": GET /api/makeup/requests?scope=mine, every status;
      a request can be cancelled while it waits (POST /api/makeup/{id}/cancel).
   ========================================================================== */
(async function () {
  "use strict";

  const me = await TT.init({ allowed: ["teacher", "hod", "coordinator"] });
  if (!me) return;

  const C = window.TT_CONFIG;
  // who decides this user's own requests (Q6: the HOD decides the coordinator's)
  const decider = me.role === "coordinator" ? "the HOD" : "the coordinator";
  const form = document.getElementById("mkForm");
  const classSel = document.getElementById("mkClass");
  const durationSel = document.getElementById("mkDuration");
  const daySel = document.getElementById("mkDay");
  const reasonInput = document.getElementById("mkReason");
  const findBtn = document.getElementById("mkFind");
  const msg = document.getElementById("mkMsg");
  const results = document.getElementById("mkResults");
  const booked = document.getElementById("mkBooked");
  const bookedMsg = document.getElementById("mkBookedMsg");
  const bookedEmpty = document.getElementById("mkBookedEmpty");

  if (me.teacher_id == null) {
    TT.showMsg(msg, "Your account is not linked to a teacher record yet, so makeup classes cannot be searched. " + TT.unlinkedHelp(me), "error");
    findBtn.disabled = true;
    return;
  }

  let names;
  let mine;
  try {
    [names, mine] = await Promise.all([
      TT.loadNames(),
      window.TTApi.request("GET", "/api/timetable", { query: { teacher_id: me.teacher_id, limit: 2000 } })
    ]);
  } catch (err) {
    TT.showError(msg, err);
    findBtn.disabled = true;
    return;
  }

  /* Unique (section, course) pairs the teacher teaches. Value "3:6" keeps
     both ids in one <option> without a lookup table. */
  const pairs = new Map();
  mine.forEach((e) => pairs.set(e.section_id + ":" + e.course_id, e));
  classSel.appendChild(TT.el("option", { text: pairs.size ? "Choose a section and course" : "You have no classes this term", attrs: { value: "" } }));
  Array.from(pairs.values())
    .sort((a, b) => a.section_id - b.section_id || a.course_id - b.course_id)
    .forEach((e) => classSel.appendChild(TT.el("option", {
      text: names.sectionLabel(e.section_id) + " · " + names.courseLabel(e.course_id),
      attrs: { value: e.section_id + ":" + e.course_id }
    })));

  function roomText(r) {
    return r.room_name + " (" + r.capacity + " seats, " + r.room_type + (r.building ? ", " + r.building : "") + ")";
  }

  async function book(slot, row, roomSel, ids) {
    const rowMsg = row.querySelector(".form-msg");
    const btn = row.querySelector("button");
    btn.disabled = true;
    try {
      const made = await window.TTApi.request("POST", "/api/makeup", {
        body: {
          course_id: ids.courseId, section_id: ids.sectionId, teacher_id: me.teacher_id,
          room_id: Number(roomSel.value), day_of_week: slot.day_of_week,
          start_time: slot.start_time, end_time: slot.end_time,
          reason: reasonInput.value.trim() || null, term: C.TERM
        }
      });
      TT.showMsg(rowMsg, made.status === "requested"
        ? "Sent to " + decider + " for approval (request #" + made.id + ")."
        : "Booked (makeup #" + made.id + ").", "ok");
      roomSel.disabled = true;
      btn.textContent = made.status === "requested" ? "Requested" : "Booked";
      await loadBooked();
    } catch (err) {
      // 409: the slot or room was taken since the search, or the room does not fit.
      TT.showError(rowMsg, err);
      btn.disabled = false;
    }
  }

  function slotRow(slot, ids) {
    const rooms = [slot.recommended_room].concat(slot.fallback_rooms || []);
    const roomSel = TT.el("select", { attrs: { "aria-label": "Room for " + slot.day_of_week + " " + TT.hhmm(slot.start_time) } },
      rooms.map((r, i) => TT.el("option", { text: (i === 0 ? "Recommended: " : "") + roomText(r), attrs: { value: String(r.room_id) } })));
    const btn = TT.el("button", { className: "btn solid", text: "Request", attrs: { type: "button" } });
    const row = TT.el("div", { className: "tt-slot" }, [
      TT.el("strong", { className: "tt-time", text: TT.hhmm(slot.start_time) + " – " + TT.hhmm(slot.end_time) }),
      roomSel,
      btn,
      TT.el("p", { className: "form-msg", attrs: { role: "alert" } })
    ]);
    (slot.soft_warnings || []).forEach((w) => row.appendChild(TT.el("p", { className: "tt-soft", text: "Note: " + w })));
    btn.addEventListener("click", () => book(slot, row, roomSel, ids));
    return row;
  }

  function renderSlots(slots, ids) {
    TT.clear(results);
    if (!slots.length) {
      results.appendChild(TT.el("p", { className: "empty", text: "No free slot found. Try another day or a shorter duration." }));
      return;
    }
    TT.DAYS.forEach((day) => {
      const today = slots.filter((s) => s.day_of_week === day);
      if (!today.length) return;
      const box = TT.el("section", { className: "tt-card tt-slots" }, [
        TT.el("h2", { text: day + " (" + today.length + " free slot" + (today.length === 1 ? "" : "s") + ")" })
      ]);
      today.forEach((s) => box.appendChild(slotRow(s, ids)));
      results.appendChild(box);
    });
  }

  const STATUS = { requested: ["Waiting for " + decider, "pending"], scheduled: ["Scheduled", "approved"],
    rejected: ["Rejected", "rejected"], cancelled: ["Cancelled", "cancelled"] };

  function makeupCard(m) {
    const [label, css] = STATUS[m.status] || [m.status, ""];
    const card = TT.el("article", { className: "paper-card" }, [
      TT.el("span", { className: "tt-status " + css, text: label }),
      TT.el("h3", { text: names.courseLabel(m.course_id) }),
      TT.el("p", { text: m.day_of_week + " " + TT.hhmm(m.start_time) + "–" + TT.hhmm(m.end_time) + (m.class_date ? " · " + m.class_date : "") }),
      TT.el("p", { text: names.sectionLabel(m.section_id) + " · Room " + names.roomLabel(m.room_id) }),
      m.reason ? TT.el("p", { text: m.reason }) : null,
      m.decision_note ? TT.el("p", { text: "Note: " + m.decision_note }) : null,
      TT.el("p", { className: "form-msg", attrs: { role: "alert" } })
    ]);
    if (m.status === "requested") {
      const btn = TT.el("button", { className: "btn dark", text: "Cancel request", attrs: { type: "button" } });
      btn.addEventListener("click", async () => {
        btn.disabled = true;
        try {
          await window.TTApi.request("POST", "/api/makeup/" + m.id + "/cancel");
          await loadBooked();
        } catch (err) {
          TT.showError(card.querySelector(".form-msg"), err);
          btn.disabled = false;
        }
      });
      card.appendChild(TT.el("div", { className: "actions" }, [btn]));
    }
    return card;
  }

  async function loadBooked() {
    try {
      // Mock mode has no requests: its makeups are booked at once (Q13)
      const rows = window.TTApi.isMock
        ? await window.TTApi.request("GET", "/api/makeup", { query: { teacher_id: me.teacher_id } })
        : await window.TTApi.request("GET", "/api/makeup/requests", { query: { scope: "mine" } });
      TT.clear(booked);
      rows.forEach((m) => booked.appendChild(makeupCard(m)));
      bookedEmpty.hidden = rows.length > 0;
      TT.showMsg(bookedMsg, "");
    } catch (err) {
      TT.showError(bookedMsg, err);
    }
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!classSel.value) {
      TT.showMsg(msg, "Choose a section and course first.", "error");
      return;
    }
    const [sectionId, courseId] = classSel.value.split(":").map(Number);
    findBtn.disabled = true;
    TT.showMsg(msg, "Searching…");
    TT.clear(results);
    try {
      const slots = await window.TTApi.request("POST", "/api/makeup/find-slots", {
        body: {
          section_id: sectionId, teacher_id: me.teacher_id, course_id: courseId,
          duration_minutes: Number(durationSel.value),
          days: daySel.value ? [daySel.value] : null,
          term: C.TERM
        }
      });
      if (slots.length) {
        TT.showMsg(msg, slots.length + " free slot" + (slots.length === 1 ? "" : "s") + " found.", "ok");
      } else {
        // Slots stay inside the section's shift (its classes' hours), so a long makeup often has none.
        TT.showMsg(msg, "No free slot" + (daySel.value ? " on " + daySel.value : " this week") + ": within the section's class " +
          "hours, the teacher, the section and a big enough room are never free together for that long. Try a shorter " +
          "duration" + (daySel.value ? " or another day." : "."), "error");
      }
      renderSlots(slots, { sectionId, courseId });
    } catch (err) {
      // 422 here is about the data (no student count, no room that fits), not the form:
      // show the server's sentence as it is.
      if (err.status === 422 && typeof err.detail === "string") TT.showMsg(msg, err.detail, "error");
      else TT.showError(msg, err);
    } finally {
      findBtn.disabled = false;
    }
  });

  await loadBooked();
})();
