
/* =========================================================
   tt-exemptions.js
   Teacher and coordinator: Submit and view one-time class exemption requests
   ========================================================= */

(async function () {
  "use strict";

  const $ = (id) => document.getElementById(id);

  const form = $("exemptionForm");
  const entrySelect = $("exemptionEntry");
  const dateInput = $("exemptionDate");
  const reasonInput = $("exemptionReason");
  const formMsg = $("exemptionFormMsg");
  const listMsg = $("exemptionListMsg");
  const list = $("exemptionList");
  const empty = $("exemptionEmpty");
  const submitBtn = $("exemptionSubmit");

  let myEntries = [];
  let names = {};

  function getArray(response) {
    if (Array.isArray(response)) return response;
    if (Array.isArray(response?.data)) return response.data;
    if (Array.isArray(response?.items)) return response.items;
    if (Array.isArray(response?.results)) return response.results;
    return [];
  }

  function message(element, text, isError = false) {
    if (!element) return;
    element.textContent = text || "";
    element.style.color = isError ? "#c0392b" : "#26734d";
  }

  function localToday() {
    const now = new Date();
    const year = now.getFullYear();
    const month = String(now.getMonth() + 1).padStart(2, "0");
    const day = String(now.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
  }

  function weekday(dateString) {
    const [year, month, day] = dateString.split("-").map(Number);
    return new Date(year, month - 1, day).getDay();
  }

  function entryWeekday(entry) {
    const value = String(
      entry.day_of_week ?? entry.day ?? ""
    ).trim().toLowerCase();

    const days = {
      sunday: 0, sun: 0,
      monday: 1, mon: 1,
      tuesday: 2, tue: 2, tues: 2,
      wednesday: 3, wed: 3,
      thursday: 4, thu: 4, thur: 4, thurs: 4,
      friday: 5, fri: 5,
      saturday: 6, sat: 6
    };

    if (/^[0-6]$/.test(value)) return Number(value);
    return days[value];
  }

  function showEntries() {
    if (!entrySelect) return;

    entrySelect.innerHTML = "";

    const first = document.createElement("option");
    first.value = "";
    first.textContent = "Select your class";
    entrySelect.appendChild(first);

    myEntries.forEach((entry) => {
      const option = document.createElement("option");
      option.value = entry.id;

      option.textContent =
        typeof TT.entryLabel === "function"
          ? TT.entryLabel(entry, names)
          : `Class #${entry.id} - ${entry.day_of_week || ""}`;

      entrySelect.appendChild(option);
    });

    if (!myEntries.length) {
      message(formMsg, "No scheduled classes were found for your account.", true);
    }
  }

  function renderRequests(requests) {
    if (!list) return;

    list.innerHTML = "";

    if (empty) empty.hidden = requests.length > 0;

    if (!requests.length) {
      message(listMsg, "You have no exemption requests yet.");
      return;
    }

    message(listMsg, "");

    requests.forEach((request) => {
      const card = document.createElement("div");
      card.className = "tt-card exemption-request-card";

      const heading = document.createElement("h3");
      heading.textContent = `Request #${request.id}`;

      const details = [
        `Class: ${request.timetable_entry_id ?? "Not available"}`,
        `Date: ${request.class_date ?? "Not available"}`,
        `Reason: ${request.reason ?? "Not available"}`,
        `Status: ${request.status ?? "Pending"}`,
        `Decision note: ${request.decision_note || "No note"}`
      ];

      card.appendChild(heading);

      details.forEach((detail) => {
        const p = document.createElement("p");
        p.textContent = detail;
        card.appendChild(p);
      });

      const status = String(request.status || "pending").toLowerCase();
      card.classList.add(`status-${status}`);

      list.appendChild(card);
    });
  }

  async function loadClasses(me) {
    const teacherId = me?.teacher_id;

    if (!teacherId) {
      throw new Error("Your teacher account ID could not be found.");
    }

    const response = await TTApi.request(
      "GET",
      `/api/timetable?teacher_id=${encodeURIComponent(teacherId)}&limit=2000`
    );

    myEntries = getArray(response);
    showEntries();
  }

  async function loadRequests() {
    message(listMsg, "Loading your requests...");

    const response = await TTApi.request(
      "GET",
      "/api/teacher-exemption-requests?scope=mine"
    );

    renderRequests(getArray(response));
  }

  if (!form || !entrySelect || !dateInput || !reasonInput) {
    console.error("Exemption page elements are missing. Check teacher-exemptions.html IDs.");
    return;
  }

  dateInput.min = localToday();

  try {
    const me = await TT.init({ allowed: ["teacher", "coordinator"] });

    names = await TT.loadNames();

    await loadClasses(me);
    await loadRequests();
  } catch (error) {
    message(formMsg, error.message || "Could not load the exemption page.", true);
    message(listMsg, error.message || "Could not load your requests.", true);
    return;
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault();

    message(formMsg, "");

    const timetableEntryId = Number(entrySelect.value);
    const classDate = dateInput.value;
    const reason = reasonInput.value.trim();

    if (!timetableEntryId) {
      message(formMsg, "Please select your class.", true);
      return;
    }

    if (!classDate || classDate < localToday()) {
      message(formMsg, "Please select today or a future date.", true);
      return;
    }

    if (reason.length < 5) {
      message(formMsg, "Please enter a reason of at least 5 characters.", true);
      return;
    }

    const selectedEntry = myEntries.find(
      (entry) => Number(entry.id) === timetableEntryId
    );

    if (!selectedEntry) {
      message(formMsg, "Selected class was not found.", true);
      return;
    }

    const selectedDay = entryWeekday(selectedEntry);

    if (selectedDay === undefined || weekday(classDate) !== selectedDay) {
      message(
        formMsg,
        "Please select a date that falls on your selected class's weekday.",
        true
      );
      return;
    }

    submitBtn.disabled = true;
    submitBtn.textContent = "Submitting...";

    try {
      await TTApi.request(
        "POST",
        "/api/teacher-exemption-requests",
        {
          body: {
            timetable_entry_id: timetableEntryId,
            class_date: classDate,
            reason: reason
          }
        }
      );

      message(formMsg, "Your exemption request has been submitted successfully.");
      form.reset();
      dateInput.min = localToday();

      await loadRequests();
    } catch (error) {
      message(
        formMsg,
        error.message || "Could not submit your request.",
        true
      );
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = "Submit Request";
    }
  });
})();
