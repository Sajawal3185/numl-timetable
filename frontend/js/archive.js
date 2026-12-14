/* ==========================================================================
   archive.js  -  shared by pastpapers.html, lecture.html and review-uploads.html.
   Load order: common.js, api.js, archive.js, then the page's own script.

   - catalog():   departments and courses from the API, for the dropdowns.
   - openFile():  a download needs the login token, which a plain <a href> cannot
                  send, so the file is fetched and handed to the browser as a blob.
   - upload():    multipart POST (FormData), answers the created item.
   - statusTag(): "Waiting for review" / "Approved" / "Not approved" label.

   Student uploads wait until an admin approves them; only approved items are
   listed for everyone (backend rule).
   ========================================================================== */
(function () {
  "use strict";
  const NUML = window.NUML;

  /* Departments by name, and courses grouped by department id. Loaded once per page. */
  let catalogPromise = null;
  NUML.catalog = function () {
    if (!catalogPromise) {
      catalogPromise = Promise.all([
        NUML.api("/api/departments"),
        NUML.api("/api/courses?limit=500")
      ]).then(([departments, courses]) => {
        const byDept = new Map();
        courses
          .slice()
          .sort((a, b) => a.code.localeCompare(b.code))
          .forEach((c) => {
            if (!byDept.has(c.department_id)) byDept.set(c.department_id, []);
            byDept.get(c.department_id).push(c);
          });
        const courseById = new Map(courses.map((c) => [c.id, c]));
        return {
          departments: departments.slice().sort((a, b) => a.name.localeCompare(b.name)),
          coursesOf: (deptId) => byDept.get(Number(deptId)) || [],
          course: (id) => courseById.get(Number(id)) || null,
          courseLabel: (id) => {
            const c = courseById.get(Number(id));
            return c ? c.code + " - " + c.title : "Course #" + id;
          }
        };
      });
    }
    return catalogPromise;
  };

  /* mode "view": open in a new tab (PDFs and images show there); "download": save it. */
  NUML.openFile = async function (path, filename, mode) {
    const token = NUML.getToken();
    if (!token) {   // logged out in another tab: nothing to fetch with
      window.location.href = NUML.loginPage();
      return;
    }
    // Open the tab now, inside the click, or the browser blocks it as a popup.
    const tab = mode === "view" ? window.open("", "_blank") : null;
    try {
      const res = await fetch(NUML.API_BASE + path, {
        headers: { Authorization: "Bearer " + token }
      });
      if (res.status === 401) {
        if (tab) tab.close();   // no empty tab left behind
        const loginPage = NUML.loginPage();   // before the token goes, as in api.js
        NUML.clearToken();
        window.location.href = loginPage;
        return;
      }
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.detail || "The file could not be loaded.");
      }
      const url = URL.createObjectURL(await res.blob());
      if (tab) {
        tab.location.href = url;
      } else {
        const a = document.createElement("a");
        a.href = url;
        a.download = filename || "file";
        document.body.appendChild(a);
        a.click();
        a.remove();
      }
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (err) {
      if (tab) tab.close();
      alert(err.message);
    }
  };

  /* POST a FormData; NUML.api sends FormData as multipart and throws {status, message} on errors. */
  NUML.upload = function (path, fields, file) {
    const form = new FormData();
    Object.entries(fields).forEach(([key, value]) => {
      if (value !== null && value !== undefined && value !== "") form.append(key, value);
    });
    form.append("file", file);
    return NUML.api(path, { method: "POST", body: form });
  };

  /* Error text for a failed request: the server's own detail when it is a sentence. */
  NUML.errorText = function (err) {
    if (err && err.status === 429) return "You have uploaded a lot in the last hour. Try again later.";
    if (err && err.status === 413) return "The file is too large (max 20 MB).";
    if (err && err.message && err.message !== "Request failed") return err.message;
    return "Something went wrong. Try again.";
  };

  const STATUS_TEXT = {
    pending: "Waiting for review",
    approved: "Approved",
    rejected: "Not approved"
  };

  /* A small coloured label. FastAPI rows have no status: they are all approved. */
  NUML.statusTag = function (status) {
    const s = status || "approved";
    const tag = document.createElement("span");
    tag.className = "status-tag status-" + s;
    tag.textContent = STATUS_TEXT[s] || s;
    return tag;
  };

  /* Whose uploads wait for review (backend UploadReview::initialStatus): everyone
     but an admin. The Archive is for students and admins only (staff get 403). */
  NUML.isReviewed = function (user) {
    return !user || user.role !== "admin";
  };

  /* File types per kind, the backend's lists. A reviewed uploader gets the safe
     subset (UploadReview::REVIEWED_EXTENSIONS): no old .doc/.ppt, .zip or .txt. */
  const FILE_TYPES = {
    papers: { staff: [".pdf", ".jpg", ".jpeg", ".png", ".doc", ".docx"], reviewed: [".pdf", ".jpg", ".jpeg", ".png", ".docx"] },
    lectures: { staff: [".pdf", ".ppt", ".pptx", ".doc", ".docx"], reviewed: [".pdf", ".pptx", ".docx"] }
  };
  NUML.fileTypes = function (kind, user) {
    const list = FILE_TYPES[kind][NUML.isReviewed(user) ? "reviewed" : "staff"];
    return {
      accept: list.join(","),
      ok: (name) => list.some((ext) => String(name).toLowerCase().endsWith(ext)),
      label: list.map((ext) => ext.slice(1).toUpperCase()).join(", ")
    };
  };

  /* "29/11/2026, 14:05" in the reader's locale, or "" for a missing or broken date. */
  NUML.when = function (value) {
    const d = new Date(value);
    return value && !isNaN(d) ? d.toLocaleString() : "";
  };

  NUML.fileSize = function (bytes) {
    if (!bytes) return "";
    return bytes < 1024 * 1024 ? Math.ceil(bytes / 1024) + " KB" : (bytes / 1024 / 1024).toFixed(1) + " MB";
  };

  /* The <option> list helper both pages already use, in one place. */
  NUML.fillSelect = function (select, items, placeholder) {
    select.replaceChildren();
    const first = new Option(placeholder, "");
    first.disabled = true;
    first.selected = true;
    select.add(first);
    items.forEach((item) => select.add(new Option(item.label, String(item.value))));
    select.value = "";
  };

  NUML.lockSelect = function (control, locked) {
    control.disabled = locked;
    control.classList.toggle("locked", locked);
  };

  /* "My uploads": the logged-in user's own papers or materials, every status. */
  NUML.renderMyUploads = async function (opts) {
    const { path, host, section, describe, what } = opts;
    let rows;
    try {
      rows = await NUML.api(path + "?mine=true&limit=100");
    } catch (err) {
      section.hidden = true;
      return;
    }
    // FastAPI ignores ?mine= and has no status: there it would list everyone's
    // papers. Keep only rows that are really ours and carry a review status.
    const me = NUML.getUser();
    rows = rows.filter(r => r.status && me && r.uploaded_by === me.id);
    host.replaceChildren();
    section.hidden = rows.length === 0;
    const catalog = await NUML.catalog();

    rows.forEach((row) => {
      const card = document.createElement("article");
      card.className = "paper-card mine-card";

      const head = document.createElement("h3");
      head.textContent = row.title;
      const line = document.createElement("p");
      line.textContent = catalog.courseLabel(row.course_id) + " · " + describe(row);
      card.append(NUML.statusTag(row.status), head, line);

      if (row.status === "rejected" && row.review_note) {
        const why = document.createElement("p");
        why.className = "review-note";
        why.textContent = "Reason: " + row.review_note;
        card.append(why);
      }
      if (row.status !== "approved") {
        const withdraw = document.createElement("button");
        withdraw.type = "button";
        withdraw.className = "btn dark";
        withdraw.textContent = row.status === "pending" ? "Withdraw" : "Delete";
        withdraw.addEventListener("click", async () => {
          if (!confirm("Delete this " + what + "?")) return;
          try {
            await NUML.api(path + "/" + row.id, { method: "DELETE" });
            card.remove();
            section.hidden = host.children.length === 0;
          } catch (err) {
            alert(NUML.errorText(err));
          }
        });
        card.append(withdraw);
      }
      host.append(card);
    });
  };
})();
