/* ==========================================================================
   resources.js  -  tools-resources.html. Needs common.js and api.js.

   The software list comes from GET /api/software-resources (decided 3 Dec:
   admins keep it; the 60 tools that used to be written out in this file are
   the backend's starting list, backend-php/database/data/software-defaults.json).
   Each tool: name, category, description, download_url, instructions (one
   step per line), courses ("Object Oriented Programming, Data Structures")
   and platforms ("Windows, macOS, Linux"). Search and filters work on the
   loaded list, 12 tools a page, as before.

   Admins also add, edit and delete tools:
     POST /api/software-resources, PUT /api/software-resources/{id},
     DELETE /api/software-resources/{id}
   (the backend checks the role; this only decides what to show). Mock mode
   reads frontend/mock/software-resources.json and can't save, so it has no form.
   Text from the list goes in with textContent only.
   ========================================================================== */
(function () {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const searchInput = $("search");
  const courseSelect = $("course");
  const categorySelect = $("category");
  const osSelect = $("os");
  const resourceList = $("list");
  const count = $("count");
  const toolsPerPage = 12;
  const canEdit = NUML.isAdmin(NUML.getUser()) && Boolean(NUML.API_BASE);

  let resources = [];
  let currentPage = 1;
  let editing = null;   // the tool in the form, or null when adding

  const split = (text, separator) => String(text || "").split(separator).map((s) => s.trim()).filter(Boolean);

  function toView(item) {
    return Object.assign({}, item, {
      courseList: split(item.courses, ","),
      osList: split(item.platforms, ","),
      steps: split(item.instructions, "\n")
    });
  }

  /* ---- Filters ------------------------------------------------------------- */
  function fillSelect(select, values, label) {
    const keep = select.value;
    select.replaceChildren();
    const all = document.createElement("option");
    all.value = "";
    all.textContent = `All ${label}`;
    select.append(all);
    [...new Set(values)].sort((a, b) => a.localeCompare(b)).forEach((value) => {
      const option = document.createElement("option");
      option.value = value;
      option.textContent = value;
      select.append(option);
    });
    select.value = [...select.options].some((o) => o.value === keep) ? keep : "";
  }

  function fillFilters() {
    fillSelect(courseSelect, resources.flatMap((r) => r.courseList), "courses");
    fillSelect(categorySelect, resources.map((r) => r.category).filter(Boolean), "categories");
    fillSelect(osSelect, resources.flatMap((r) => r.osList), "operating systems");
  }

  /* ---- Cards --------------------------------------------------------------- */
  function createResourceCard(resource) {
    const card = document.createElement("article");
    card.className = "card";

    const title = document.createElement("h3");
    title.textContent = resource.name;
    card.append(title);

    if (resource.category) {
      const category = document.createElement("p");
      category.className = "small";
      category.textContent = resource.category;
      card.append(category);
    }

    if (resource.description) {
      const description = document.createElement("p");
      description.textContent = resource.description;
      card.append(description);
    }

    if (resource.courseList.length) {
      const courses = document.createElement("p");
      courses.className = "small";
      courses.textContent = `Courses: ${resource.courseList.join(", ")}`;
      card.append(courses);
    }

    if (resource.osList.length) {
      const operatingSystems = document.createElement("div");
      resource.osList.forEach((operatingSystem) => {
        const label = document.createElement("span");
        label.className = "os-label";
        label.textContent = operatingSystem;
        operatingSystems.append(label);
      });
      card.append(operatingSystems);
    }

    if (resource.steps.length) {
      const details = document.createElement("details");
      const summary = document.createElement("summary");
      summary.textContent = "Installation steps";
      details.append(summary);
      const steps = document.createElement("ol");
      resource.steps.forEach((step) => {
        const item = document.createElement("li");
        item.textContent = step;
        steps.append(item);
      });
      details.append(steps);
      card.append(details);
    }

    // A second guard after the backend's: only an http(s) link becomes clickable.
    if (isWebLink(resource.download_url || "")) {
      const link = document.createElement("a");
      link.className = "button";
      link.href = resource.download_url;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = "Download / Visit";
      card.append(link);
    } else {
      const none = document.createElement("p");
      none.className = "small";
      none.textContent = "No download link yet.";
      card.append(none);
    }

    if (canEdit) {
      const tools = document.createElement("div");
      tools.className = "res-card-admin";
      const edit = document.createElement("button");
      edit.type = "button";
      edit.className = "button secondary";
      edit.textContent = "Edit";
      edit.addEventListener("click", () => startEdit(resource));
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "button secondary";
      remove.textContent = "Delete";
      remove.addEventListener("click", () => removeTool(resource, remove));
      tools.append(edit, remove);
      card.append(tools);
    }

    return card;
  }

  function renderResources() {
    const searchTerm = searchInput.value.trim().toLocaleLowerCase();
    const selectedCourse = courseSelect.value;
    const selectedCategory = categorySelect.value;
    const selectedOs = osSelect.value;

    const filteredResources = resources.filter((resource) => {
      const searchableText = [resource.name, resource.category, resource.description, ...resource.courseList, ...resource.osList]
        .join(" ").toLocaleLowerCase();
      return searchableText.includes(searchTerm)
        && (!selectedCourse || resource.courseList.includes(selectedCourse))
        && (!selectedCategory || resource.category === selectedCategory)
        && (!selectedOs || resource.osList.includes(selectedOs));
    });

    const totalPages = Math.ceil(filteredResources.length / toolsPerPage);
    currentPage = Math.min(currentPage, Math.max(1, totalPages));
    const startIndex = (currentPage - 1) * toolsPerPage;
    const pageResources = filteredResources.slice(startIndex, startIndex + toolsPerPage);

    resourceList.replaceChildren();
    count.textContent = filteredResources.length === 1 ? "1 tool" : `${filteredResources.length} tools`;

    if (filteredResources.length === 0) {
      const message = document.createElement("p");
      message.className = "empty";
      message.textContent = resources.length ? "No tools match your filters." : "No tools in the list yet.";
      resourceList.append(message);
    } else {
      pageResources.forEach((resource) => resourceList.append(createResourceCard(resource)));
    }
    renderPagination(totalPages);
  }

  function renderPagination(totalPages) {
    let pagination = $("pagination");
    if (!pagination) {
      pagination = document.createElement("div");
      pagination.id = "pagination";
      pagination.className = "pagination";
      resourceList.after(pagination);
    }
    pagination.replaceChildren();
    if (totalPages <= 1) return;

    const previousButton = document.createElement("button");
    previousButton.type = "button";
    previousButton.textContent = "Previous";
    previousButton.disabled = currentPage === 1;
    previousButton.addEventListener("click", () => { currentPage -= 1; renderResources(); });

    const pageInfo = document.createElement("span");
    pageInfo.textContent = `Page ${currentPage} of ${totalPages}`;

    const nextButton = document.createElement("button");
    nextButton.type = "button";
    nextButton.textContent = "Next";
    nextButton.disabled = currentPage === totalPages;
    nextButton.addEventListener("click", () => { currentPage += 1; renderResources(); });

    pagination.append(previousButton, pageInfo, nextButton);
  }

  /* The API gives at most 300 tools per request (300 is the backend's limit), so
     ask page by page until a page comes back short. Today there are 60. At most
     MAX_PAGES requests (6,000 tools): a backend that ignored skip would otherwise
     send full pages forever. */
  const PAGE = 300;
  const MAX_PAGES = 20;
  async function loadAll() {
    const all = [];
    for (let n = 0; n < MAX_PAGES; n++) {
      const page = await NUML.api(`/api/software-resources?limit=${PAGE}&skip=${n * PAGE}`);
      all.push(...page);
      if (page.length < PAGE) return all;
    }
    throw new Error(`the list did not end after ${MAX_PAGES} requests`);
  }

  async function load() {
    count.textContent = "Loading tools…";
    try {
      resources = (await loadAll()).map(toView);
    } catch (err) {
      count.textContent = "";
      resourceList.replaceChildren();
      const message = document.createElement("p");
      message.className = "empty";
      message.textContent = "Could not load the tools: " + err.message;
      resourceList.append(message);
      return;
    }
    fillFilters();
    renderResources();
  }

  [searchInput].forEach((input) => input.addEventListener("input", () => { currentPage = 1; renderResources(); }));
  [courseSelect, categorySelect, osSelect].forEach((select) => select.addEventListener("change", () => { currentPage = 1; renderResources(); }));

  /* ---- Admins: add, edit, delete ------------------------------------------- */
  const form = $("rfForm");
  const formMsg = $("rfMsg");
  const platformBoxes = () => [...form.querySelectorAll("fieldset input[type=checkbox]")];

  function say(text, kind) {
    formMsg.textContent = text || "";
    formMsg.className = "form-msg res-wide" + (kind ? " " + kind : "");
  }

  function resetForm() {
    editing = null;
    form.reset();
    $("rfTitle").textContent = "Add a tool";
    $("rfSave").textContent = "Add tool";
    $("rfCancel").hidden = true;
  }

  function startEdit(resource) {
    editing = resource;
    $("rfName").value = resource.name;
    $("rfCategory").value = resource.category || "";
    $("rfLink").value = resource.download_url;
    $("rfCourses").value = resource.courseList.join(", ");
    $("rfDesc").value = resource.description || "";
    $("rfSteps").value = resource.steps.join("\n");
    platformBoxes().forEach((box) => { box.checked = resource.osList.includes(box.value); });
    $("rfBox").open = true;
    $("rfTitle").textContent = "Edit: " + resource.name;
    $("rfSave").textContent = "Save changes";
    $("rfCancel").hidden = false;
    say("");
    $("resAdmin").scrollIntoView({ behavior: "smooth", block: "start" });
    $("rfName").focus();
  }

  async function removeTool(resource, button) {
    if (button.disabled) return;
    if (!window.confirm(`Delete "${resource.name}" from the list?`)) return;
    button.disabled = true;   // a double-click sends one DELETE; the reload redraws the card
    try {
      await NUML.api("/api/software-resources/" + resource.id, { method: "DELETE" });
    } catch (err) {
      button.disabled = false;
      say(err.message, "error");
      return;
    }
    if (editing && editing.id === resource.id) resetForm();
    say(`"${resource.name}" deleted.`, "ok");
    await load();
  }

  /* The whole link is parsed, not just its start (the form is novalidate): an
     http(s) link with a host and no spaces. The backend checks it again. */
  function isWebLink(value) {
    if (/\s/.test(value)) return false;
    let url;
    try { url = new URL(value); } catch { return false; }
    return (url.protocol === "http:" || url.protocol === "https:") && url.hostname !== "";
  }

  async function save(event) {
    event.preventDefault();
    const name = $("rfName").value.trim();
    const link = $("rfLink").value.trim();
    if (!name) { say("Enter the tool's name.", "error"); $("rfName").focus(); return; }
    if (!isWebLink(link)) { say("Enter a full web link that starts with http:// or https://, like https://example.org/download.", "error"); $("rfLink").focus(); return; }

    const orNull = (value) => (value.trim() === "" ? null : value.trim());
    const body = {
      name,
      category: orNull($("rfCategory").value),
      download_url: link,
      description: orNull($("rfDesc").value),
      instructions: orNull(split($("rfSteps").value, "\n").join("\n")),
      courses: orNull(split($("rfCourses").value, ",").join(", ")),
      platforms: orNull(platformBoxes().filter((box) => box.checked).map((box) => box.value).join(", "))
    };

    $("rfSave").disabled = true;
    say("Saving…");
    try {
      if (editing) await NUML.api("/api/software-resources/" + editing.id, { method: "PUT", body });
      else await NUML.api("/api/software-resources", { method: "POST", body });
    } catch (err) {
      say(err.message, "error");
      return;
    } finally {
      $("rfSave").disabled = false;
    }
    say(editing ? `"${name}" saved.` : `"${name}" added to the list.`, "ok");
    resetForm();
    await load();
  }

  if (canEdit) {
    $("resAdmin").hidden = false;
    form.addEventListener("submit", save);
    $("rfCancel").addEventListener("click", () => { resetForm(); say(""); });
  }

  load();
})();
