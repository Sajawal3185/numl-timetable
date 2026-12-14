/* ==========================================================================
   pastpaper.js  -  pastpapers.html. Needs common.js, api.js, archive.js first.

   Filters: department -> subject (course) -> year -> paper type, then
   GET /api/exam-papers lists the approved papers.
   Upload: one POST /api/exam-papers per chosen file. Anyone logged in may
   upload; a student's paper waits for an admin to approve it, and the
   "My uploads" list shows where each of your uploads stands.
   ========================================================================== */
const $ = id => document.getElementById(id);
const thisYear = new Date().getFullYear();
const FIRST_YEAR = 2015;
const MAX_FILES = 10;
const MAX_MB = 20;

// The backend's exam types (StoreExamPaperRequest::TYPES)
const PAPER_TYPES = [
  { value: "midterm", label: "Midterm" },
  { value: "final", label: "Final" },
  { value: "quiz", label: "Quiz" },
  { value: "sessional", label: "Sessional" },
  { value: "other", label: "Other" }
];
const typeLabel = value => (PAPER_TYPES.find(t => t.value === value) || { label: value }).label;
const SEMESTERS = ["Fall", "Spring", "Summer"];

let catalog = null;

function years() {
  const list = [];
  for (let y = thisYear; y >= FIRST_YEAR; y--) list.push({ value: y, label: String(y) });
  return list;
}

const deptOptions = () => catalog.departments.map(d => ({ value: d.id, label: d.code + " - " + d.name }));
const courseOptions = deptId => catalog.coursesOf(deptId).map(c => ({ value: c.id, label: c.code + " - " + c.title }));

// ---------- Filters ----------
function initFilters() {
  NUML.fillSelect($("fDept"), deptOptions(), "Choose Department");
  NUML.fillSelect($("fSubject"), [], "Choose Subject");
  NUML.fillSelect($("fYear"), years(), "Choose Year");
  NUML.fillSelect($("fType"), PAPER_TYPES, "Choose Paper Type");
  NUML.lockSelect($("fSubject"), true);
  NUML.lockSelect($("fYear"), true);
  NUML.lockSelect($("fType"), true);

  $("fDept").addEventListener("change", () => {
    NUML.fillSelect($("fSubject"), courseOptions($("fDept").value), "Choose Subject");
    NUML.fillSelect($("fYear"), years(), "Choose Year");
    NUML.fillSelect($("fType"), PAPER_TYPES, "Choose Paper Type");
    NUML.lockSelect($("fSubject"), false);
    NUML.lockSelect($("fYear"), true);
    NUML.lockSelect($("fType"), true);
    show();
  });
  $("fSubject").addEventListener("change", () => {
    NUML.lockSelect($("fYear"), false);
    NUML.lockSelect($("fType"), true);
    show();
  });
  $("fYear").addEventListener("change", () => {
    NUML.lockSelect($("fType"), false);
    show();
  });
  $("fType").addEventListener("change", show);
}

// ---------- Results ----------
function paperCard(paper) {
  const card = document.createElement("article");
  card.className = "paper-card";

  const heading = document.createElement("h3");
  heading.textContent = paper.title;

  const details = document.createElement("p");
  details.textContent = [catalog.courseLabel(paper.course_id), paper.term, typeLabel(paper.exam_type)]
    .filter(Boolean).join(" · ");

  const by = document.createElement("p");
  by.textContent = paper.instructor_name ? "Instructor: " + paper.instructor_name : "";

  const files = document.createElement("ul");
  files.className = "files";
  const item = document.createElement("li");
  const name = document.createElement("span");
  name.textContent = paper.original_filename + (paper.file_size ? " (" + NUML.fileSize(paper.file_size) + ")" : "");

  const path = "/api/exam-papers/" + paper.id + "/download";
  const view = document.createElement("button");
  view.type = "button";
  view.className = "btn";
  view.textContent = "View";
  view.addEventListener("click", () => NUML.openFile(path, paper.original_filename, "view"));
  const download = document.createElement("button");
  download.type = "button";
  download.className = "btn solid";
  download.textContent = "Download";
  download.addEventListener("click", () => NUML.openFile(path, paper.original_filename, "download"));

  item.append(name, view, download);
  files.append(item);
  card.append(heading, details);
  if (paper.instructor_name) card.append(by);
  card.append(files);
  return card;
}

let searchNo = 0;   // only the newest search may draw the list (answers can arrive out of order)

async function show() {
  const mine = ++searchNo;
  const course = $("fSubject").value;
  const year = $("fYear").value;
  const type = $("fType").value;
  const list = $("list");
  list.replaceChildren();
  $("empty").hidden = true;

  if (!course || !year || !type) {
    $("hint").hidden = false;
    return;
  }
  $("hint").hidden = true;

  try {
    const query = new URLSearchParams({ course_id: course, year, exam_type: type, limit: 100 });
    const papers = await NUML.api("/api/exam-papers?" + query);
    if (mine !== searchNo) return;   // a newer search started meanwhile
    list.replaceChildren();
    papers.forEach(p => list.append(paperCard(p)));
    $("empty").hidden = papers.length > 0;
  } catch (err) {
    $("note").textContent = NUML.errorText(err);
  }
}

// ---------- Upload ----------
function resetUploadForm() {
  $("uploadForm").reset();
  NUML.fillSelect($("uDept"), deptOptions(), "Choose Department");
  NUML.fillSelect($("uSubject"), [], "Choose Subject");
  NUML.fillSelect($("uSemester"), SEMESTERS.map(s => ({ value: s, label: s })), "Choose Semester");
  NUML.fillSelect($("uYear"), years(), "Choose Year");
  NUML.fillSelect($("uType"), PAPER_TYPES, "Choose Paper Type");
  NUML.lockSelect($("uSubject"), true);
}

function setupUpload() {
  const form = $("uploadForm");
  const message = $("uMsg");
  const me = NUML.getUser();
  const types = NUML.fileTypes("papers", me);   // students: no old .doc (backend rule)
  $("uFile").accept = types.accept;
  $("uploadNote").textContent = NUML.isReviewed(me)
    ? "An admin checks every student upload before it appears for everyone. You can follow it under \"My uploads\"."
    : "Your upload is published right away.";

  resetUploadForm();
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
    resetUploadForm();
    form.hidden = true;
    message.textContent = "";
  });

  form.addEventListener("submit", async event => {
    event.preventDefault();
    const courseId = $("uSubject").value;
    const semester = $("uSemester").value;
    const year = $("uYear").value;
    const type = $("uType").value;
    const instructor = $("uInstructor").value.trim();
    const files = Array.from($("uFile").files);
    message.className = "form-msg error";

    if (!courseId || !semester || !year || !type) {
      message.textContent = "Please complete all fields.";
      return;
    }
    if (files.length === 0) {
      message.textContent = "Please choose a file.";
      return;
    }
    if (files.length > MAX_FILES) {
      message.textContent = `You can upload at most ${MAX_FILES} files at once.`;
      return;
    }
    for (const file of files) {
      if (!types.ok(file.name)) {
        message.textContent = `${file.name}: only ${types.label} files are allowed.`;
        return;
      }
      if (file.size > MAX_MB * 1024 * 1024) {
        message.textContent = `${file.name} is over the ${MAX_MB} MB limit.`;
        return;
      }
    }

    const course = catalog.course(courseId);
    const title = `${course ? course.code : "Paper"} ${typeLabel(type)} ${semester} ${year}`;
    const submit = form.querySelector("button[type=submit]");
    submit.disabled = true;
    message.className = "form-msg";
    message.textContent = "Uploading...";

    let pending = 0;
    let done = 0;
    try {
      for (const [i, file] of files.entries()) {
        const paper = await NUML.upload("/api/exam-papers", {
          course_id: courseId,
          title: files.length > 1 ? `${title} (${i + 1})` : title,
          term: `${semester} ${year}`,
          exam_type: type,
          year,
          instructor_name: instructor
        }, file);
        done++;
        if (paper.status === "pending") pending++;
      }
      message.className = "form-msg ok";
      message.textContent = pending
        ? `Thank you! ${done} file(s) sent for review. They appear here once an admin approves them.`
        : `Uploaded ${done} file(s).`;
      resetUploadForm();
      show();
    } catch (err) {
      message.className = "form-msg error";
      message.textContent = (done ? `${done} file(s) uploaded, then: ` : "") + NUML.errorText(err);
    } finally {
      submit.disabled = false;
      refreshMine();
    }
  });
}

function refreshMine() {
  return NUML.renderMyUploads({
    path: "/api/exam-papers",
    host: $("mineList"),
    section: $("mine"),
    what: "paper",
    describe: p => [p.term, typeLabel(p.exam_type), p.original_filename].filter(Boolean).join(" · ")
  });
}

// ---------- Start ----------
(async function init() {
  try {
    catalog = await NUML.catalog();
  } catch (err) {
    $("note").textContent = "Subjects could not be loaded: " + NUML.errorText(err);
    return;
  }
  initFilters();
  setupUpload();
  refreshMine();
})();
