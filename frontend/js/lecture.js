/* ==========================================================================
   lecture.js  -  lecture.html. Needs common.js, api.js, archive.js first.

   Filters: department -> subject (course) -> year, plus a title search.
   GET /api/lecture-materials?course_id= loads the approved lectures of a
   subject once; year and title are filtered here in the page.
   Upload: POST /api/lecture-materials. Anyone logged in may upload; a
   student's lecture waits for an admin to approve it ("My uploads").
   ========================================================================== */
const $ = id => document.getElementById(id);
const thisYear = new Date().getFullYear();
const FIRST_YEAR = 2018;
const MAX_MB = 20;

let catalog = null;
let loaded = [];   // approved lectures of the chosen subject

const deptOptions = () => catalog.departments.map(d => ({ value: d.id, label: d.name }));
const courseOptions = deptId => catalog.coursesOf(deptId).map(c => ({ value: c.id, label: c.code + " - " + c.title }));

/* Uploads store the year as the term ("2024"); older rows may say "Fall 2024". */
const yearOf = lecture => {
  const m = String(lecture.term || lecture.created_at || "").match(/(19|20)\d{2}/);
  return m ? Number(m[0]) : null;
};

// ---------- Title Search ----------
function normalizeWord(word) {
  let result = word.toLowerCase();
  if (result.length > 4 && result.endsWith("ies")) {
    result = result.slice(0, -3) + "y";
  } else if (result.length > 4 && /(ches|shes|xes|zes|ses|sses)$/.test(result)) {
    result = result.slice(0, -2);
  } else if (result.length > 3 && result.endsWith("s") && !result.endsWith("ss")) {
    result = result.slice(0, -1);
  }
  return result;
}

function normalizeTitle(value) {
  const commonWords = ["and", "the", "of", "a", "an", "for", "to", "in", "on", "with"];
  return String(value || "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter(word => word && !commonWords.includes(word))
    .map(normalizeWord);
}

function titleMatches(lectureTitle, searchText) {
  const searchWords = normalizeTitle(searchText);
  if (searchWords.length === 0) return true;
  const titleWords = normalizeTitle(lectureTitle);
  return searchWords.every(searchWord =>
    titleWords.some(titleWord => titleWord === searchWord || titleWord.startsWith(searchWord))
  );
}

// ---------- Filters ----------
function initFilters() {
  NUML.fillSelect($("fDept"), deptOptions(), "Choose Department");
  NUML.fillSelect($("fSubject"), [], "Choose Subject");
  NUML.fillSelect($("fYear"), [], "Choose Year");
  $("fTitle").value = "";
  NUML.lockSelect($("fSubject"), true);
  NUML.lockSelect($("fYear"), true);
  NUML.lockSelect($("fTitle"), true);
}

function setupFilters() {
  $("fDept").addEventListener("change", () => {
    NUML.fillSelect($("fSubject"), courseOptions($("fDept").value), "Choose Subject");
    NUML.fillSelect($("fYear"), [], "Choose Year");
    $("fTitle").value = "";
    loaded = [];
    NUML.lockSelect($("fSubject"), false);
    NUML.lockSelect($("fYear"), true);
    NUML.lockSelect($("fTitle"), true);
    showLectures();
  });

  let loadNo = 0;   // only the newest subject's answer counts (answers can arrive out of order)
  $("fSubject").addEventListener("change", async () => {
    const mine = ++loadNo;
    $("fTitle").value = "";
    NUML.lockSelect($("fTitle"), true);
    let rows;
    try {
      rows = await NUML.api("/api/lecture-materials?" + new URLSearchParams({ course_id: $("fSubject").value, limit: 200 }));
    } catch (err) {
      rows = [];
      $("hint").textContent = NUML.errorText(err);
    }
    if (mine !== loadNo) return;
    loaded = rows;
    const yearsWithLectures = [...new Set(loaded.map(yearOf).filter(Boolean))].sort((a, b) => b - a);
    NUML.fillSelect($("fYear"), yearsWithLectures.map(y => ({ value: y, label: String(y) })), "Choose Year");
    NUML.lockSelect($("fYear"), loaded.length === 0);
    $("hint").textContent = loaded.length
      ? "Choose a year. You can also search by lecture title."
      : "No lectures uploaded for this subject yet.";
    $("hint").hidden = false;
    showLectures();
  });

  $("fYear").addEventListener("change", () => {
    $("fTitle").value = "";
    NUML.lockSelect($("fTitle"), !$("fYear").value);
    showLectures();
  });

  $("fTitle").addEventListener("input", showLectures);
}

// ---------- Results ----------
function lectureCard(lecture) {
  const card = document.createElement("article");
  card.className = "paper-card";

  const title = document.createElement("h3");
  title.textContent = lecture.title;
  const course = document.createElement("p");
  course.textContent = catalog.courseLabel(lecture.course_id);
  const meta = document.createElement("p");
  meta.textContent = [lecture.instructor_name, yearOf(lecture) ? "Year: " + yearOf(lecture) : ""].filter(Boolean).join(" · ");
  const fileName = document.createElement("p");
  fileName.textContent = lecture.original_filename + (lecture.file_size ? " (" + NUML.fileSize(lecture.file_size) + ")" : "");

  const path = "/api/lecture-materials/" + lecture.id + "/download";
  const actions = document.createElement("div");
  actions.className = "actions";
  const view = document.createElement("button");
  view.type = "button";
  view.className = "btn";
  view.textContent = "View Slides";
  view.addEventListener("click", () => NUML.openFile(path, lecture.original_filename, "view"));
  const download = document.createElement("button");
  download.type = "button";
  download.className = "btn solid";
  download.textContent = "Download";
  download.addEventListener("click", () => NUML.openFile(path, lecture.original_filename, "download"));
  actions.append(view, download);

  card.append(title, course, meta, fileName, actions);
  return card;
}

function showLectures() {
  const year = $("fYear").value;
  const list = $("list");
  list.replaceChildren();
  $("empty").hidden = true;

  if (!$("fSubject").value || !year) {
    $("hint").hidden = false;
    return;
  }
  $("hint").hidden = true;

  const results = loaded.filter(l => String(yearOf(l)) === year && titleMatches(l.title, $("fTitle").value.trim()));
  results.forEach(l => list.append(lectureCard(l)));
  $("empty").hidden = results.length > 0;
}

// ---------- Upload ----------
function uploadYears() {
  const list = [];
  for (let y = thisYear; y >= FIRST_YEAR; y--) list.push({ value: y, label: String(y) });
  return list;
}

function initUploadSelects() {
  NUML.fillSelect($("uDept"), deptOptions(), "Choose Department");
  NUML.fillSelect($("uSubject"), [], "Choose Subject");
  NUML.fillSelect($("uYear"), uploadYears(), "Choose Year");
  NUML.lockSelect($("uSubject"), true);
}

function setupUpload() {
  const form = $("uploadForm");
  const message = $("uMsg");
  const me = NUML.getUser();
  const role = me ? me.role : "student";
  const types = NUML.fileTypes("lectures", me);   // students: no old .doc/.ppt (backend rule)
  $("uFile").accept = types.accept;

  // Students and admins upload here (teachers, HODs and coordinators get 403), so
  // the instructor is always typed; an admin may leave it out.
  $("uInstructor").required = role === "student";
  $("uploadNote").textContent = NUML.isReviewed(me)
    ? "An admin checks every student upload before it appears for everyone. You can follow it under \"My uploads\"."
    : "Your upload is published right away.";

  initUploadSelects();
  $("uDept").addEventListener("change", () => {
    NUML.fillSelect($("uSubject"), courseOptions($("uDept").value), "Choose Subject");
    NUML.lockSelect($("uSubject"), false);
  });
  $("toggleUpload").addEventListener("click", () => {
    form.hidden = !form.hidden;
    message.textContent = "";
    message.className = "form-msg";
  });
  $("cancelUpload").addEventListener("click", () => {
    form.reset();
    initUploadSelects();
    form.hidden = true;
    message.textContent = "";
    message.className = "form-msg";
  });

  form.addEventListener("submit", async event => {
    event.preventDefault();
    const courseId = $("uSubject").value;
    const title = $("uTitle").value.trim();
    const year = $("uYear").value;
    const instructor = $("uInstructor").value.trim();
    const file = $("uFile").files[0];
    message.className = "form-msg error";

    if (!courseId || !title || !year || !file || (role === "student" && !instructor)) {
      message.textContent = "Please fill in all fields.";
      return;
    }
    if (!types.ok(file.name)) {
      message.textContent = `Only ${types.label} files are allowed.`;
      return;
    }
    if (file.size > MAX_MB * 1024 * 1024) {
      message.textContent = `Maximum file size is ${MAX_MB} MB.`;
      return;
    }

    const submit = form.querySelector("button[type=submit]");
    submit.disabled = true;
    message.className = "form-msg";
    message.textContent = "Uploading...";
    try {
      const lecture = await NUML.upload("/api/lecture-materials", {
        course_id: courseId,
        title,
        material_type: "slides",
        term: year,
        instructor_name: instructor
      }, file);
      message.className = "form-msg ok";
      message.textContent = lecture.status === "pending"
        ? "Thank you! Your lecture was sent for review. It appears here once an admin approves it."
        : "Uploaded.";
      form.reset();
      initUploadSelects();
      if (String(lecture.course_id) === $("fSubject").value) $("fSubject").dispatchEvent(new Event("change"));
    } catch (err) {
      message.className = "form-msg error";
      message.textContent = NUML.errorText(err);
    } finally {
      submit.disabled = false;
      refreshMine();
    }
  });
}

function refreshMine() {
  return NUML.renderMyUploads({
    path: "/api/lecture-materials",
    host: $("mineList"),
    section: $("mine"),
    what: "lecture",
    describe: l => [l.instructor_name, l.term, l.original_filename].filter(Boolean).join(" · ")
  });
}

// ---------- Start ----------
document.addEventListener("DOMContentLoaded", async () => {
  try {
    catalog = await NUML.catalog();
  } catch (err) {
    $("hint").textContent = "Subjects could not be loaded: " + NUML.errorText(err);
    return;
  }
  initFilters();
  setupFilters();
  setupUpload();
  refreshMine();
});
