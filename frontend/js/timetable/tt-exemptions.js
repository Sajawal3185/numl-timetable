/* ==========================================================================
   tt-exemptions.js - teacher-exemptions.html: Class Change Requests (teachers).

   A teacher picks one of THEIR classes and asks to move it to any day and time
   that suits them, with a reason. It is for the whole timetable, not one date.
   The coordinator accepts (the class moves) or rejects with a note.

   The page says nothing about clashes: the teacher just asks, and the
   coordinator sorts clashes out on Approvals (decided 24 Dec).

   (The file, the page and the URL say "exemption" because the feature began as
   a one-date exemption. Renaming them would break saved links.)

   API: GET /api/timetable?teacher_id=, GET and POST /api/teacher-exemption-requests
   ========================================================================== */

(async function () {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const form = $("exemptionForm");
  const entrySelect = $("exemptionEntry");
  const daySelect = $("exemptionDay");
  const startInput = $("exemptionStart");
  const endInput = $("exemptionEnd");
  const reasonInput = $("exemptionReason");
  const formMsg = $("exemptionFormMsg");
  const listMsg = $("exemptionListMsg");
  const list = $("exemptionList");
  const empty = $("exemptionEmpty");
  const submitBtn = $("exemptionSubmit");

  const HOURS = window.TT_CONFIG.WORKING_HOURS;
  const URL = "/api/teacher-exemption-requests";
  let myEntries = [];

  const slotText = (day, start, end) => day + " " + TT.hhmm(start) + "–" + TT.hhmm(end);
  const minutes = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
  const chosenEntry = () => myEntries.find((e) => e.id === Number(entrySelect.value));

  /* ---- My requests ------------------------------------------------------- */

  function requestCard(r) {
    const line = (text) => TT.el("p", { text });
    return TT.el("article", { className: "paper-card" }, [
      TT.el("span", { className: "tt-status " + r.status, text: r.status === "approved" ? "accepted" : r.status }),
      TT.el("h3", { text: "Request #" + r.id }),
      // course_code is null once the class itself has been deleted
      line("Class: " + (r.course_code ? r.course_code + " · " + r.section : "removed from the timetable")),
      r.from_day ? line((r.status === "pending" ? "Now: " : "Was: ") + slotText(r.from_day, r.from_start, r.from_end)) : null,
      // a request from the old one-date form has a date and no suggested slot
      r.suggested_day ? line((r.status === "approved" ? "Moved to: " : "You asked for: ") + slotText(r.suggested_day, r.suggested_start, r.suggested_end))
        : line("For one date: " + r.class_date),
      line("Reason: " + r.reason),
      r.decision_note ? line("Coordinator's note: " + r.decision_note) : null,
      line("Sent " + TT.when(r.created_at))
    ]);
  }

  async function loadRequests() {
    try {
      const requests = await window.TTApi.request("GET", URL);
      TT.clear(list);
      requests.forEach((r) => list.appendChild(requestCard(r)));
      empty.hidden = requests.length > 0;
      TT.showMsg(listMsg, "");
    } catch (err) {
      TT.showError(listMsg, err);
    }
  }

  /* ---- The form ---------------------------------------------------------- */

  /* What is wrong with the form, in the order of its fields; "" when nothing is.
     The server checks all of it again. */
  function problem() {
    const entry = chosenEntry();
    if (!entry) return "Please select your class.";
    if (!daySelect.value) return "Please select the day that suits you.";
    if (!startInput.value || !endInput.value) return "Please enter the time that suits you, from and to.";
    if (endInput.value <= startInput.value) return "The end time must be after the start time.";
    // "HH:MM" strings compare correctly as text
    if (startInput.value < HOURS.start || endInput.value > HOURS.end) {
      return "Please choose a time between " + HOURS.start + " and " + HOURS.end + ".";
    }
    if (daySelect.value === entry.day_of_week && startInput.value === TT.hhmm(entry.start_time) && endInput.value === TT.hhmm(entry.end_time)) {
      return "This class is already at that day and time.";
    }
    if (reasonInput.value.trim().length < 5) return "Please enter a reason of at least 5 characters.";
    return "";
  }

  /* The start is chosen: suggest an end that keeps the class its usual length.
     Only a suggestion, and only while the end is empty, so it never undoes
     what the teacher typed. */
  function suggestEnd() {
    const entry = chosenEntry();
    if (!entry || !startInput.value || endInput.value) return;
    const end = minutes(startInput.value) + minutes(entry.end_time) - minutes(entry.start_time);
    if (end <= minutes(HOURS.end)) {
      endInput.value = String(Math.floor(end / 60)).padStart(2, "0") + ":" + String(end % 60).padStart(2, "0");
    }
  }

  async function send(event) {
    event.preventDefault();
    const wrong = problem();
    if (wrong) {
      TT.showMsg(formMsg, wrong, "error");
      return;
    }
    submitBtn.disabled = true;   // no second request from a double click
    TT.showMsg(formMsg, "Sending…");
    try {
      const sent = await window.TTApi.request("POST", URL, {
        body: {
          timetable_entry_id: Number(entrySelect.value),
          suggested_day: daySelect.value,
          suggested_start: startInput.value,
          suggested_end: endInput.value,
          reason: reasonInput.value.trim()
        }
      });
      form.reset();
      TT.showMsg(formMsg, "Request #" + sent.id + " sent to the coordinator. You will be told when it is decided.", "ok");
      await loadRequests();
    } catch (err) {
      TT.showError(formMsg, err);
    } finally {
      submitBtn.disabled = false;
    }
  }

  /* ---- Start -------------------------------------------------------------- */

  const me = await TT.init({ allowed: ["teacher"] });
  if (!me) return;

  [startInput, endInput].forEach((input) => { input.min = HOURS.start; input.max = HOURS.end; });
  startInput.addEventListener("change", suggestEnd);
  form.addEventListener("submit", send);
  loadRequests();

  if (me.teacher_id == null) {   // an account not linked to its classes yet
    entrySelect.options[0].textContent = "No classes";
    submitBtn.disabled = true;
    TT.showMsg(formMsg, "Your account is not linked to your classes yet. " + TT.unlinkedHelp(me), "error");
    return;
  }

  try {
    const [names, entries] = await Promise.all([
      TT.loadNames(),
      window.TTApi.request("GET", "/api/timetable", { query: { teacher_id: me.teacher_id, limit: 2000 } })
    ]);
    myEntries = entries.sort(TT.byDayTime);
    entrySelect.options[0].textContent = myEntries.length ? "Select your class" : "No classes";
    myEntries.forEach((e) => entrySelect.appendChild(TT.el("option", { text: TT.entryLabel(e, names), attrs: { value: String(e.id) } })));
    if (!myEntries.length) TT.showMsg(formMsg, "You have no classes on the timetable.", "error");
  } catch (err) {
    TT.showError(formMsg, err);
  }
})();
