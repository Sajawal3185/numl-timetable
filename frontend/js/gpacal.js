
const gradePoints = {
  "A+": 4.00,
  "A": 4.00,
  "B+": 3.50,
  "B": 3.00,
  "C+": 2.50,
  "C": 2.00,
  "D+": 1.50,
  "D": 1.00,
  "F": 0.00
};

const courseRows = document.getElementById("course-rows");

let calculatedGPA = null;
let calculatedCredits = 0;

// Create grade options
function makeGradeOptions(selected = "A") {
  return Object.keys(gradePoints)
    .map(grade => `
      <option value="${grade}" ${grade === selected ? "selected" : ""}>
        ${grade} (${gradePoints[grade].toFixed(2)})
      </option>
    `)
    .join("");
}

// Add a new course row
function addCourse(name = "", grade = "A", credits = "3", code = "") {
  const row = document.createElement("tr");

  row.innerHTML = `
    <td class="row-number"></td>

    <td>
      <input
        class="course-name"
        type="text"
        aria-label="Course name"
        placeholder="e.g. Enter Subject"
      >
    </td>

    <td>
      <input
        class="course-code"
        type="text"
        aria-label="Course code"
        placeholder="e.g. SE-311"
        maxlength="20"
      >
    </td>

    <td>
      <select class="grade-select" aria-label="Grade">
        ${makeGradeOptions(grade)}
      </select>
    </td>

    <td>
      <input
        class="credit-input"
        type="number"
        aria-label="Credit hours"
        min="1"
        max="3"
        step="1"
        value="${credits}"
        required
      >
    </td>

    <td>
      <button
        class="remove-course"
        type="button"
        aria-label="Remove course"
      >×</button>
    </td>
  `;

  row.querySelector(".course-name").value = name;
  row.querySelector(".course-code").value = code;   // a property, never markup

  row.querySelector(".remove-course").addEventListener("click", () => {
    row.remove();
    updateRowNumbers();
    calculatedGPA = null;
  });

  row.querySelectorAll("input, select").forEach(input => {
    input.addEventListener("input", () => {
      calculatedGPA = null;
    });

    input.addEventListener("change", () => {
      calculatedGPA = null;
    });
  });

  courseRows.appendChild(row);
  updateRowNumbers();
}

// Update course numbers
function updateRowNumbers() {
  const rows = courseRows.querySelectorAll("tr");

  rows.forEach((row, index) => {
    row.querySelector(".row-number").textContent = index + 1;
  });
}

// Calculate semester GPA
function calculateSemesterGPA() {
  const error = document.getElementById("gpa-error");
  const message = document.getElementById("gpa-message");

  error.textContent = "";
  message.textContent = "";
  calculatedGPA = null;

  const rows = [...courseRows.querySelectorAll("tr")];

  if (rows.length === 0) {
    error.textContent = "Please add at least one course.";
    return;
  }

  let totalCredits = 0;
  let totalQualityPoints = 0;

  for (let i = 0; i < rows.length; i++) {
    const name = rows[i]
      .querySelector(".course-name")
      .value.trim();

    const grade = rows[i]
      .querySelector(".grade-select").value;

    const credits = Number(
      rows[i].querySelector(".credit-input").value
    );

    if (name === "") {
      error.textContent = `Please enter a name for course ${i + 1}.`;
      rows[i].querySelector(".course-name").focus();
      return;
    }

    if (!Number.isInteger(credits) || credits < 1 || credits > 3) {
      error.textContent =
        `Enter valid credit hours (1–3) for ${name}.`;
      rows[i].querySelector(".credit-input").focus();
      return;
    }

    if (!(grade in gradePoints)) {
      error.textContent = `Select a valid grade for ${name}.`;
      return;
    }

    totalCredits += credits;
    totalQualityPoints += gradePoints[grade] * credits;
  }

  if (totalCredits <= 0) {
    error.textContent = "Total credit hours must be greater than zero.";
    return;
  }

  calculatedGPA = totalQualityPoints / totalCredits;
  calculatedCredits = totalCredits;

  document.getElementById("gpa-result").textContent =
    calculatedGPA.toFixed(2);

  document.getElementById("total-credits").textContent =
    totalCredits.toString();

  document.getElementById("total-quality-points").textContent =
    totalQualityPoints.toFixed(2);

  message.textContent = "Semester GPA calculated successfully.";

  document.getElementById("current-gpa").value =
    calculatedGPA.toFixed(2);

  document.getElementById("current-credits").value =
    totalCredits;
}

// Add course button
document.getElementById("add-course").addEventListener("click", () => {
  addCourse();
});

// Calculate GPA button
document.getElementById("calculate-gpa").addEventListener("click", () => {
  calculateSemesterGPA();
});

// Switch between GPA and CGPA sections
document.querySelectorAll(".tab").forEach(tab => {
  tab.addEventListener("click", () => {
    document.querySelectorAll(".tab").forEach(item => {
      item.classList.remove("active");
    });

    tab.classList.add("active");

    const showGPA = tab.dataset.tab === "gpa";

    document.getElementById("gpa-panel")
      .classList.toggle("hidden", !showGPA);

    document.getElementById("cgpa-panel")
      .classList.toggle("hidden", showGPA);

    // "Save this semester" belongs to the semester tab
    document.getElementById("save-panel")
      .classList.toggle("hidden", !showGPA);
  });
});

// Transfer calculated GPA to the CGPA form
document.getElementById("use-current-gpa").addEventListener("click", () => {
  const error = document.getElementById("cgpa-error");

  if (calculatedGPA === null) {
    error.textContent = "Calculate your semester GPA first.";
    return;
  }

  error.textContent = "";

  document.getElementById("current-gpa").value =
    calculatedGPA.toFixed(2);

  document.getElementById("current-credits").value =
    calculatedCredits;
});

// Calculate cumulative CGPA
document.getElementById("cgpa-form").addEventListener("submit", event => {
  event.preventDefault();

  const error = document.getElementById("cgpa-error");
  const message = document.getElementById("cgpa-message");

  error.textContent = "";
  message.textContent = "";

  const previousCGPA = Number(
    document.getElementById("previous-cgpa").value
  );

  const previousCredits = Number(
    document.getElementById("previous-credits").value
  );

  const currentGPA = Number(
    document.getElementById("current-gpa").value
  );

  const currentCredits = Number(
    document.getElementById("current-credits").value
  );

  if (
    !Number.isFinite(previousCGPA) ||
    previousCGPA < 0 ||
    previousCGPA > 4 ||
    !Number.isFinite(currentGPA) ||
    currentGPA < 0 ||
    currentGPA > 4 ||
    !Number.isFinite(previousCredits) ||
    previousCredits < 0 ||
    !Number.isFinite(currentCredits) ||
    currentCredits <= 0
  ) {
    error.textContent =
      "Check your values. GPA/CGPA must be between 0 and 4. " +
      "Previous credits cannot be negative, and current credits must be greater than zero.";
    return;
  }

  const totalCredits = previousCredits + currentCredits;

  if (totalCredits <= 0) {
    error.textContent = "Total credit hours must be greater than zero.";
    return;
  }

  const newCGPA =
    (
      previousCGPA * previousCredits +
      currentGPA * currentCredits
    ) / totalCredits;

  document.getElementById("cgpa-result").textContent =
    newCGPA.toFixed(2);

  message.textContent =
    `Based on ${totalCredits} total credit hours.`;
});

// Initial example course
addCourse();


/* ==========================================================================
   Saved record: a logged-in student keeps their semesters on the server and
   gets their CGPA from them (the backend uses the same NUML scale as above).
     POST   /api/gpa/records   {term, course_code, course_title, credit_hours, grade}
                               one per course; 409 if that course is already
                               saved for that semester
     GET    /api/gpa/records   every saved course
     GET    /api/gpa/summary   {cgpa, total_credit_hours, terms: [{term, gpa, credit_hours}]}
     DELETE /api/gpa/records/{id}
   Mock mode (no API_BASE) has no server: the calculator above still works.
   ========================================================================== */
(function () {
  "use strict";

  const N = window.NUML;
  if (!N || !N.api || !N.API_BASE || !N.getUser()) return;

  const $ = (id) => document.getElementById(id);
  const TERM = /^(fall|spring|summer)\s+(\d{4})$/i;
  let summary = null;

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  $("save-panel").hidden = false;
  $("record-panel").hidden = false;
  $("use-record").hidden = false;

  /* ---- Save the semester in the table -------------------------------------- */
  $("save-semester").addEventListener("click", async () => {
    const error = $("save-error");
    const done = $("save-message");
    error.textContent = "";
    done.textContent = "";

    const typed = $("save-term").value.trim().replace(/\s+/g, " ");
    const m = typed.match(TERM);
    if (!m) {
      error.textContent = "Enter the semester like Fall 2026 or Spring 2027.";
      $("save-term").focus();
      return;
    }
    const term = m[1].charAt(0).toUpperCase() + m[1].slice(1).toLowerCase() + " " + m[2];

    calculateSemesterGPA();   // checks every row the same way as Calculate
    if (calculatedGPA === null) {
      error.textContent = "Fix the course list first: " + $("gpa-error").textContent;
      return;
    }

    const rows = [...courseRows.querySelectorAll("tr")].map((row) => ({
      row,
      code: row.querySelector(".course-code").value.trim().toUpperCase(),
      name: row.querySelector(".course-name").value.trim(),
      grade: row.querySelector(".grade-select").value,
      credits: Number(row.querySelector(".credit-input").value)
    }));
    const missing = rows.find((r) => r.code === "");
    if (missing) {
      error.textContent = "Enter the course code of " + missing.name + " to save it.";
      missing.row.querySelector(".course-code").focus();
      return;
    }
    const codes = rows.map((r) => r.code);
    const twice = codes.find((c, i) => codes.indexOf(c) !== i);
    if (twice) {
      error.textContent = twice + " is in the list twice.";
      return;
    }

    /* One request per course (the API saves one at a time). Each course is tried
       even if an earlier one failed, and the message names every course: saved,
       already saved, or not saved and why. Saving again is safe: courses already
       in the record answer 409 and are left as they were. A 401 or 403 stops it,
       since every later course would get the same answer. */
    $("save-semester").disabled = true;
    done.textContent = "Saving…";
    const saved = [], already = [], failed = [];
    let stoppedAt = -1;
    try {
      for (const [i, r] of rows.entries()) {
        try {
          await N.api("/api/gpa/records", { method: "POST", body: {
            term, course_code: r.code, course_title: r.name, credit_hours: r.credits, grade: r.grade
          } });
          saved.push(r.code);
        } catch (err) {
          // The backend's only 409 here is "This course is already saved for that term"
          // (GpaController::addRecord, same term and course code for this student).
          if (err.status === 409) already.push(r.code);
          else {
            failed.push(r.code + " (" + err.message + ")");
            if (err.status === 401 || err.status === 403) { stoppedAt = i + 1; break; }
          }
        }
      }
    } finally {
      $("save-semester").disabled = false;
    }
    const notTried = stoppedAt > 0 ? rows.slice(stoppedAt).map((r) => r.code) : [];
    done.textContent = [
      saved.length ? "Saved for " + term + ": " + saved.join(", ") + "." : "",
      already.length ? "Already in your record for " + term + ": " + already.join(", ") + " (delete it below to change it)." : ""
    ].filter(Boolean).join(" ");
    if (failed.length) {
      error.textContent = "Not saved: " + failed.join(", ") + "." +
        (notTried.length ? " Not tried: " + notTried.join(", ") + "." : "") +
        " Press Save again to retry them; the courses already saved are skipped.";
    }
    await loadRecord();
  });

  /* ---- The record --------------------------------------------------------- */
  async function loadRecord() {
    const error = $("record-error");
    error.textContent = "";
    let records;
    try {
      [records, summary] = await Promise.all([N.api("/api/gpa/records"), N.api("/api/gpa/summary")]);
    } catch (err) {
      error.textContent = "Could not load your record: " + err.message;
      return;
    }
    $("record-cgpa").textContent = summary.terms.length ? Number(summary.cgpa).toFixed(2) : "—";
    $("record-credits").textContent = String(summary.total_credit_hours || 0);
    $("record-count").textContent = String(summary.terms.length);
    $("record-empty").hidden = records.length > 0;

    const box = $("record-terms");
    box.replaceChildren();
    summary.terms.forEach((t) => {
      const courses = records.filter((r) => r.term === t.term);
      const section = el("div", "record-term");
      section.appendChild(el("h3", null, t.term + " · GPA " + Number(t.gpa).toFixed(2) + " · " + t.credit_hours + " credit hours"));
      const table = el("table", "course-table record-table");
      const head = el("tr");
      ["Code", "Course", "Credit Hours", "Grade", ""].forEach((h) => head.appendChild(el("th", null, h)));
      table.appendChild(el("thead")).appendChild(head);
      const body = table.appendChild(el("tbody"));
      courses.forEach((c) => {
        const tr = body.appendChild(el("tr"));
        tr.append(el("td", null, c.course_code), el("td", null, c.course_title || "—"),
          el("td", null, c.credit_hours), el("td", null, c.grade));
        const remove = el("button", "remove-course", "×");
        remove.type = "button";
        remove.setAttribute("aria-label", "Delete " + c.course_code + " from " + c.term);
        remove.addEventListener("click", () => deleteRecord(c));
        tr.appendChild(el("td")).appendChild(remove);
      });
      const wrap = el("div", "table-wrap");
      wrap.appendChild(table);
      section.appendChild(wrap);
      box.appendChild(section);
    });
  }

  async function deleteRecord(c) {
    if (!window.confirm("Delete " + c.course_code + " from " + c.term + "?")) return;
    try {
      await N.api("/api/gpa/records/" + c.id, { method: "DELETE" });
    } catch (err) {
      $("record-error").textContent = err.message;
      return;
    }
    await loadRecord();
  }

  /* ---- CGPA tab: start from the saved record ------------------------------- */
  $("use-record").addEventListener("click", () => {
    const error = $("cgpa-error");
    if (!summary || !summary.terms.length) {
      error.textContent = "You have no saved semesters yet.";
      return;
    }
    error.textContent = "";
    $("previous-cgpa").value = Number(summary.cgpa).toFixed(2);
    $("previous-credits").value = summary.total_credit_hours;
  });

  loadRecord();
})();
