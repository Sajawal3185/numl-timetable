/* ==========================================================================
   review.js  -  review-uploads.html (admins only).
   Needs common.js, api.js, archive.js first.

   GET  /api/exam-papers?status=pending and /api/lecture-materials?status=pending
   POST .../{id}/approve {instructor_name?}   or   .../{id}/reject {note?}
   One reviewer decides: an admin (the Archive is admin-run since 1 Dec; HODs
   no longer review). The uploader is notified.
   ========================================================================== */
(function () {
  "use strict";
  const $ = id => document.getElementById(id);
  const me = NUML.getUser();

  // The backend checks the role on every call; this only keeps others off the page.
  if (!NUML.isAdmin(me)) {
    window.location.replace(NUML.PAGES.dashboard);
    return;
  }
  $("scope").textContent = "As an admin you review uploads for every department.";

  const KINDS = {
    papers: { path: "/api/exam-papers", label: "Past paper" },
    lectures: { path: "/api/lecture-materials", label: "Lecture" }
  };

  let catalog = null;

  function describe(kind, row) {
    if (kind === "papers") {
      return [row.term, row.exam_type, row.instructor_name ? "Instructor: " + row.instructor_name : ""].filter(Boolean).join(" · ");
    }
    return [row.instructor_name ? "Instructor: " + row.instructor_name : "", row.term].filter(Boolean).join(" · ");
  }

  function card(kind, row) {
    const { path, label } = KINDS[kind];
    const el = document.createElement("article");
    el.className = "paper-card review-card";

    const tag = document.createElement("span");
    tag.className = "status-tag status-pending";
    tag.textContent = label;
    const title = document.createElement("h3");
    title.textContent = row.title;
    const course = document.createElement("p");
    course.textContent = catalog.courseLabel(row.course_id);
    const meta = document.createElement("p");
    meta.textContent = describe(kind, row);
    const when = document.createElement("p");
    const uploaded = NUML.when(row.created_at);
    when.textContent = [uploaded ? "Uploaded " + uploaded : "", row.original_filename +
      (row.file_size ? " (" + NUML.fileSize(row.file_size) + ")" : "")].filter(Boolean).join(" · ");

    // A student types the instructor's name: the reviewer may correct it before approving.
    const instructorLabel = document.createElement("label");
    instructorLabel.className = "review-instructor";
    instructorLabel.textContent = "Instructor (fix it if the uploader got it wrong) ";
    const instructor = document.createElement("input");
    instructor.type = "text";
    instructor.maxLength = 100;
    instructor.value = row.instructor_name || "";
    instructor.placeholder = "e.g. Dr. Ahmed Raza";
    instructorLabel.append(instructor);

    const download = path + "/" + row.id + "/download";
    const view = document.createElement("button");
    view.type = "button";
    view.className = "btn";
    view.textContent = "Open file";
    view.addEventListener("click", () => NUML.openFile(download, row.original_filename, "view"));

    const approve = document.createElement("button");
    approve.type = "button";
    approve.className = "btn solid";
    approve.textContent = "Approve";

    const note = document.createElement("input");
    note.type = "text";
    note.maxLength = 300;
    note.placeholder = "Reason (optional), e.g. wrong subject, unreadable";
    note.className = "review-reason";
    const reject = document.createElement("button");
    reject.type = "button";
    reject.className = "btn dark";
    reject.textContent = "Reject";

    const result = document.createElement("p");
    result.className = "form-msg";

    async function decide(action) {
      approve.disabled = reject.disabled = true;
      try {
        // The note is optional (the backend takes none); the name is sent only when it was changed.
        const name = instructor.value.trim();
        const body = action === "reject"
          ? { note: note.value.trim() }
          : (name && name !== (row.instructor_name || "") ? { instructor_name: name } : undefined);
        await NUML.api(path + "/" + row.id + "/" + action, { method: "POST", body });
        el.classList.add("decided");
        result.className = "form-msg ok";
        result.textContent = action === "approve" ? "Approved: it is public now." : "Rejected: the uploader was told.";
        actions.remove();
        instructorLabel.remove();
        refreshEmpty();
      } catch (err) {
        result.className = "form-msg error";
        result.textContent = NUML.errorText(err);
        approve.disabled = reject.disabled = false;
      }
    }
    approve.addEventListener("click", () => decide("approve"));
    reject.addEventListener("click", () => decide("reject"));

    const actions = document.createElement("div");
    actions.className = "actions review-actions";
    actions.append(view, approve, note, reject);
    el.append(tag, title, course, meta, when, instructorLabel, actions, result);
    return el;
  }

  function refreshEmpty() {
    const open = $("list").querySelectorAll(".review-card:not(.decided)").length;
    $("empty").hidden = open > 0;
  }

  async function load() {
    const list = $("list");
    list.replaceChildren();
    $("msg").textContent = "Loading...";
    const kinds = $("kind").value === "all" ? ["papers", "lectures"] : [$("kind").value];
    try {
      const results = await Promise.all(kinds.map(k =>
        // FastAPI ignores ?status= (no review there): keep only rows that say pending
        NUML.api(KINDS[k].path + "?status=pending&limit=200")
          .then(rows => rows.filter(row => row.status === "pending").map(row => ({ kind: k, row })))
      ));
      const items = results.flat().sort((a, b) => String(a.row.created_at).localeCompare(String(b.row.created_at)));
      items.forEach(({ kind, row }) => list.append(card(kind, row)));   // oldest first: first come, first served
      $("msg").textContent = items.length ? items.length + " waiting for review." : "";
      refreshEmpty();
    } catch (err) {
      $("msg").className = "form-msg error";
      $("msg").textContent = NUML.errorText(err);
    }
  }

  (async function init() {
    try {
      catalog = await NUML.catalog();
    } catch (err) {
      $("msg").textContent = "Courses could not be loaded: " + NUML.errorText(err);
      return;
    }
    $("kind").addEventListener("change", load);
    load();
  })();
})();
