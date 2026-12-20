// The Innsane back office. The page is a shell: it knows nothing about
// hotels. Services ship their panels as JavaScript modules, deployed with
// the website, and the page asks the website which ones to load.
//
// A panel module exports:
// - title: the panel's heading.
// - create(element): renders the fields for a new hotel, and returns a
//   function reading them as the service's part of the request.
// - edit(element, hotel): renders the service's data from the composed hotel,
//   and returns { changes, saved }. changes() returns the service's part of
//   the request saving the page, or undefined if nothing changed. saved() is
//   called once the changes are on their way. Read-only panels return nothing.
//
// Creating a hotel is one request, POST /back-office/hotels/{id}, with one
// part for each service: each service's composition handler in the gateway
// reads its part and sends a command to its back end, all in one
// transactional session. The hotel ID is generated here, so retrying the
// request can't create the hotel twice.
//
// Saving works the same way: the page has one Save button, and sends one
// request, PATCH /back-office/hotels/{id}, with the parts of the panels that
// changed. Either all the changes go out, or none does.

const $ = (id) => document.getElementById(id);
const hotelId = new URLSearchParams(location.search).get("hotel");

$("show-owners").addEventListener("change", (e) =>
  document.body.classList.toggle("show-owners", e.target.checked));

function status(message, kind = "info") {
  const el = $("status");
  el.textContent = message;
  el.dataset.kind = kind;
  el.hidden = !message;
}

// Reads a rejection. Validation errors are keyed by service, like
// "sales.rate": they're grouped by service, to show each one in its panel.
async function problem(response) {
  const fallback = `${response.status} ${response.statusText}`;
  try {
    const body = await response.json();
    const errors = {};
    for (const [key, messages] of Object.entries(body.errors ?? {})) {
      const service = key.split(".")[0].toLowerCase();
      (errors[service] ??= []).push(...messages);
    }
    return { message: body.detail ?? body.title ?? fallback, errors };
  } catch {
    return { message: fallback, errors: {} };
  }
}

// Writes carry an idempotency key: the gateway uses it as the ID of the
// messages it sends, so a retried request doesn't send them twice.
async function write(method, path, body, idempotencyKey) {
  return fetch(path, {
    method,
    headers: { "Content-Type": "application/json", "Idempotency-Key": `"${idempotencyKey}"` },
    body: JSON.stringify(body),
  });
}

// Each panel gets a section the shell owns: a heading, the panel's own
// element, and a place for the errors the gateway returns for that service.
function panelElement(panel, container) {
  const section = document.createElement("section");
  section.className = "panel";
  section.dataset.owner = panel.service;
  const heading = document.createElement("h2");
  heading.textContent = panel.title;
  const body = document.createElement("div");
  const errors = document.createElement("ul");
  errors.className = "panel-errors";
  errors.setAttribute("role", "alert");
  errors.hidden = true;
  section.append(heading, body, errors);
  container.append(section);
  panel.section = section;
  panel.errors = errors;
  return body;
}

function showErrors(panels, errors = {}) {
  for (const panel of panels) {
    const messages = errors[panel.service] ?? [];
    panel.errors.replaceChildren(...messages.map((message) => {
      const item = document.createElement("li");
      item.textContent = message;
      return item;
    }));
    panel.errors.hidden = messages.length === 0;
  }
}

async function loadPanels() {
  const response = await fetch("/back-office/panels");
  const panels = await response.json();
  return Promise.all(panels.map(async (p) => ({ ...p, ...(await import(`/${p.module}`)) })));
}

async function create(panels) {
  const id = crypto.randomUUID();
  $("subtitle").textContent = "Add a hotel. Each service's panel collects the data that service owns, and all of it is sent in one request.";
  const readers = panels.map((panel) => [panel.service, panel.create(panelElement(panel, $("create-panels")))]);
  $("create").hidden = false;

  $("create").addEventListener("submit", async (e) => {
    e.preventDefault();
    const body = Object.fromEntries(readers.map(([service, read]) => [service, read()]));
    status("Adding the hotel…");
    showErrors(panels);
    const response = await write("POST", `/back-office/hotels/${id}`, body, id);
    if (!response.ok) {
      const { message, errors } = await problem(response);
      status(`The hotel wasn't added: ${message}`, "error");
      showErrors(panels, errors);
      return;
    }

    // The gateway only sent commands: the services' back ends add the hotel
    // asynchronously, so it can take a moment to show up.
    status("Hotel added. Opening it…");
    location.assign(`back-office.html?hotel=${id}`);
  });
}

// A hotel just added may not be there yet: the services' back ends process
// the commands asynchronously. Retry for a few seconds before giving up.
async function load() {
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(`/back-office/hotels/${hotelId}`);
    if (response.status !== 404 || attempt === 10) {
      return response;
    }
    status("Loading the hotel…");
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

async function edit(panels) {
  const response = await load();
  status("");
  if (response.status === 404) {
    status("This hotel isn't there yet. If you just added it, the services may still be processing it: refresh in a moment.", "error");
    return;
  }
  if (!response.ok) {
    status(`The hotel couldn't be loaded: ${(await problem(response)).message}`, "error");
    return;
  }

  const hotel = await response.json();
  $("subtitle").textContent = "Each panel shows and edits the data its service owns. Saving sends all the changes in one request.";
  for (const panel of panels) {
    panel.editor = panel.edit(panelElement(panel, $("edit-panels")), hotel) ?? {};
  }
  $("edit").hidden = false;

  const changed = () => panels.filter((panel) => panel.editor.changes?.() !== undefined);
  const save = $("save");
  const saved = $("saved");

  // The key belongs to a set of changes: retrying the same changes, after a
  // failure, reuses it. Different changes get a new one.
  let idempotencyKey = null;
  let keyedChanges = null;

  function update() {
    const pending = changed();
    for (const panel of panels) {
      panel.section.classList.toggle("changed", pending.includes(panel));
    }
    save.disabled = pending.length === 0;
    saved.dataset.kind = "info";
    saved.textContent = pending.length === 0
      ? ""
      : `Unsaved changes: ${pending.map((panel) => panel.title.split(":")[0]).join(", ")}.`;
  }

  $("edit").addEventListener("input", update);
  // Panels can change without an input event, for example when a click picks
  // a range of nights.
  $("edit").addEventListener("click", () => queueMicrotask(update));

  window.addEventListener("beforeunload", (e) => {
    if (changed().length > 0) {
      e.preventDefault();
    }
  });

  $("edit").addEventListener("submit", async (e) => {
    e.preventDefault();
    const pending = changed();
    if (pending.length === 0) {
      return;
    }

    const body = Object.fromEntries(pending.map((panel) => [panel.service, panel.editor.changes()]));
    if (JSON.stringify(body) !== keyedChanges) {
      keyedChanges = JSON.stringify(body);
      idempotencyKey = crypto.randomUUID();
    }
    save.disabled = true;
    saved.dataset.kind = "info";
    saved.textContent = "Saving…";
    showErrors(panels);
    const result = await write("PATCH", `/back-office/hotels/${hotelId}`, body, idempotencyKey);
    if (!result.ok) {
      const { message, errors } = await problem(result);
      save.disabled = false;
      saved.dataset.kind = "error";
      saved.textContent = `Nothing was saved: ${message}`;
      showErrors(panels, errors);
      return;
    }

    // The gateway only sent commands: each service's back end applies its
    // change a moment later. The panels show what's on its way.
    keyedChanges = null;
    for (const panel of pending) {
      panel.editor.saved?.();
    }
    update();
    saved.textContent = `Saved. ${pending.map((panel) => panel.title.split(":")[0]).join(", ")} ${pending.length === 1 ? "applies" : "apply"} the changes in a moment.`;
  });

  update();
}

const panels = await loadPanels();
if (panels.length === 0) {
  $("no-panels").hidden = false;
} else if (hotelId) {
  await edit(panels);
} else {
  await create(panels);
}
