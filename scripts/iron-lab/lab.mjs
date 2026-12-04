const $ = (id) => document.getElementById(id);
const modes = {
  current: "Prompt actual",
  revised: "Prompt revisado",
  protected: "Planchado protegido",
};
const verdicts = { approved: "Aprobada", dubious: "Dudosa", rejected: "Rechazada" };
const edits = {};
const selected = new Set();
let cohort = "tuning";
let tuningMode = "current";
let state;
let busy = false;
let timer;
let noticeTimer;

const usd = (micros) => `US$${(micros / 1_000_000).toLocaleString("es", { minimumFractionDigits: 2, maximumFractionDigits: 6 })}`;
const asset = (id, kind) => `/media/${id}.${kind}.webp`;

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function notice(text, isError = false) {
  clearTimeout(noticeTimer);
  $("notice").textContent = text;
  $("notice").classList.toggle("is-error", isError);
  $("notice").hidden = false;
  noticeTimer = setTimeout(() => { $("notice").hidden = true; }, isError ? 8500 : 4000);
}

async function api(url, options) {
  const response = await fetch(url, options);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || `Solicitud fallida (${response.status})`);
  return data;
}

function post(url, value) {
  return api(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(value) });
}

function history() {
  const versions = new Map(state.versions.map((version) => [version.id, version]));
  return state.batches.flatMap((batch) => batch.runs.map((run) => ({ ...run, version: versions.get(batch.versionId) })));
}

function candidate() {
  return state.versions.find((version) => version.id === state.candidateId);
}

function updatePrompt() {
  const { config } = state;
  const chosen = candidate();
  const held = cohort === "holdout";
  const mode = held ? (chosen?.mode || "current") : tuningMode;
  $("mode").value = mode;
  $("mode").disabled = held;
  $("prompt").readOnly = held || mode === "current";
  $("prompt").value = held ? (chosen?.prompt || "") : (edits[mode] || (mode === "current" ? config.currentPrompt : config.revisedPrompt));
  $("mode-help").textContent = held
    ? (chosen ? `${modes[chosen.mode]} · versión ${chosen.id.slice(0, 7)}` : "Elige una versión candidata para usar las fotos reservadas.")
    : (mode === "protected" ? "Usa un recorte transparente como referencia. El prompt orienta la guía y la protección conserva áreas del recorte." : "Puedes adjuntar un recorte para comparar los métodos con la misma referencia.");
}

function controls() {
  const batch = state.batches.at(-1);
  const running = batch?.runs.some((run) => run.status === "running");
  const reviewing = batch?.runs.some((run) => run.status === "ready" && !run.verdict);
  const mode = cohort === "holdout" ? candidate()?.mode : $("mode").value;
  const count = selected.size;
  const { billing } = state;
  const estimate = count * (billing.imageMicros + (mode === "protected" ? billing.detectionMicros : 0));
  let reason = "";
  if (running) reason = "La tanda anterior está procesando.";
  else if (reviewing) reason = "Califica los resultados de la última tanda.";
  else if (!mode) reason = "Guarda una versión candidata.";
  else if (mode === "protected" && state.photos.some((photo) => selected.has(photo.id) && !photo.hasCutout)) reason = "Adjunta los recortes de las fotos seleccionadas.";
  else if (billing.estimatedMicros + estimate > billing.budgetMicros) reason = "La tanda supera el presupuesto estimado.";
  $("selection-count").textContent = `${count} de 5 fotos seleccionadas`;
  $("batch-cost").textContent = usd(estimate);
  $("run-block").textContent = reason;
  $("run").disabled = busy || !!reason || count === 0;
  $("run").textContent = billing.live ? "Enviar tanda a Gemini" : "Simular tanda";
  $("files").disabled = busy;
}

function preview(id, kind, alt, label, action) {
  const button = element("button", "", "preview");
  button.type = "button";
  button.setAttribute("aria-label", `${label} · ${alt}`);
  const image = element("img");
  image.src = asset(id, kind);
  image.alt = alt;
  image.loading = "lazy";
  button.append(image, element("span", label));
  button.addEventListener("click", action);
  return button;
}

function inspect(photo, run) {
  const dialog = $("inspector");
  const comparison = $("comparison");
  $("inspect-title").textContent = photo.name;
  $("zoom").value = "1";
  comparison.dataset.zoom = "1";
  comparison.replaceChildren();
  const source = run?.source || "original";
  const views = [[photo.id, source, source === "cutout" ? "Recorte de referencia" : "Original"]];
  if (run) views.push([run.id, "result", `${modes[run.version.mode]} · ${run.version.id.slice(0, 7)}`]);
  for (const [id, kind, title] of views) {
    const figure = element("figure");
    const scroll = element("div", "", "compare-frame");
    scroll.tabIndex = 0;
    scroll.setAttribute("aria-label", title);
    const image = element("img");
    image.src = asset(id, kind);
    image.alt = title;
    scroll.append(image);
    figure.append(element("figcaption", title), scroll);
    comparison.append(figure);
  }
  const frames = [...comparison.querySelectorAll(".compare-frame")];
  if (frames.length === 2) {
    for (const frame of frames) {
      const other = frames.find((item) => item !== frame);
      frame.addEventListener("scroll", () => {
        if (Math.abs(frame.scrollLeft - other.scrollLeft) > 1) other.scrollLeft = frame.scrollLeft;
        if (Math.abs(frame.scrollTop - other.scrollTop) > 1) other.scrollTop = frame.scrollTop;
      });
    }
  }
  dialog.showModal();
}

function renderGallery(runs) {
  const photos = state.photos.filter((photo) => photo.cohort === cohort);
  const gallery = $("gallery");
  gallery.replaceChildren();
  if (!photos.length) {
    gallery.append(element("p", "Añade fotos a este grupo para empezar.", "empty"));
    return;
  }
  for (const photo of photos) {
    const row = element("article", "", "photo");
    const identity = element("div", "", "photo-ident");
    const label = element("label");
    const selection = element("input");
    selection.type = "checkbox";
    selection.checked = selected.has(photo.id);
    selection.addEventListener("change", () => {
      if (selection.checked && selected.size === 5) {
        selection.checked = false;
        notice("Selecciona hasta cinco fotos por tanda.", true);
        return;
      }
      if (selection.checked) selected.add(photo.id);
      else selected.delete(photo.id);
      controls();
    });
    label.append(selection, photo.name);
    identity.append(label, preview(photo.id, "original", photo.name, "Original", () => inspect(photo)));

    if (photo.hasCutout) {
      identity.append(element("span", "Recorte adjunto", "muted"));
    } else {
      const cutout = element("input", "", "visually-hidden");
      cutout.id = `cutout-${photo.id}`;
      cutout.type = "file";
      cutout.accept = "image/png,image/webp";
      const attach = element("label", "Adjuntar recorte", "file-button button secondary");
      attach.htmlFor = cutout.id;
      cutout.addEventListener("change", async () => {
        const file = cutout.files[0];
        if (!file) return;
        try {
          await api(`/api/cutouts?id=${photo.id}`, { method: "POST", body: file });
          await load();
        } catch (error) {
          notice(error.message, true);
          cutout.value = "";
        }
      });
      identity.append(cutout, attach);
    }
    row.append(identity);

    for (const [mode, title] of Object.entries(modes)) {
      const column = element("div");
      column.append(element("p", title, "column-title"));
      const matches = runs.filter((run) => run.photoId === photo.id && run.version.mode === mode).reverse();
      const available = matches.filter((run) => run.status === "ready");
      if (available.length) {
        const [latest, ...older] = available;
        const label = latest.verdict ? verdicts[latest.verdict] : "Inspeccionar";
        column.append(preview(latest.id, "result", photo.name, label, () => inspect(photo, latest)));
        if (older.length) {
          const past = element("select", "", "history");
          past.setAttribute("aria-label", `Versiones anteriores de ${title} · ${photo.name}`);
          past.append(new Option("Versiones anteriores", ""));
          for (const run of older) past.append(new Option(`${run.version.id.slice(0, 7)} · ${verdicts[run.verdict] || "Sin veredicto"} · ${run.source === "cutout" ? "Recorte" : "Original"}`, run.id));
          past.addEventListener("change", () => {
            const run = older.find((item) => item.id === past.value);
            if (run) inspect(photo, run);
            past.value = "";
          });
          column.append(past);
        }
      } else {
        const status = { running: "Procesando…", failed: "Falló" }[matches[0]?.status] || "Sin resultado";
        column.append(element("span", status, "unavailable"));
      }
      row.append(column);
    }
    gallery.append(row);
  }
}

function renderBatch(runs) {
  const results = $("results");
  const batch = state.batches.at(-1);
  results.replaceChildren();
  if (!batch) return;
  const pending = batch.runs.filter((run) => run.status === "ready" && !run.verdict).length;
  const done = batch.runs.filter((run) => run.status !== "running").length;
  $("batch-summary").textContent = `${done} de ${batch.runs.length} completadas · ${pending} por revisar`;
  for (const result of batch.runs) {
    const run = runs.find((item) => item.id === result.id);
    const photo = state.photos.find((item) => item.id === run.photoId);
    const card = element("article", "", "result");
    card.append(element("p", photo.name));
    if (run.status !== "ready") {
      card.append(element("p", run.error || "Procesando…", run.error ? "failure" : "muted"));
    } else {
      card.append(preview(run.id, "result", photo.name, "Comparar con la referencia", () => inspect(photo, run)));
      const review = element("select");
      review.id = `review-${run.id}`;
      review.append(new Option("Selecciona un veredicto", ""));
      review.options[0].disabled = true;
      for (const [key, caption] of Object.entries(verdicts)) review.append(new Option(caption, key));
      review.value = run.verdict || "";
      const label = element("label", "Veredicto");
      label.htmlFor = review.id;
      review.addEventListener("change", async () => {
        try {
          await post("/api/reviews", { runId: run.id, verdict: review.value });
          await load();
          $(review.id)?.focus();
        } catch (error) {
          notice(error.message, true);
          review.value = run.verdict || "";
        }
      });
      card.append(label, review);
    }
    if (run.durationMs !== undefined) card.append(element("p", `${(run.durationMs / 1000).toFixed(1)} s`, "muted"));
    results.append(card);
  }
}

function renderCandidate(runs) {
  const approved = new Set(runs.filter((run) => run.verdict === "approved").map((run) => run.version.id));
  const picker = $("candidate");
  const previousChoice = picker.value;
  const locked = state.batches.some((batch) => batch.cohort === "holdout");
  picker.replaceChildren(new Option("Elige un método y prompt", ""));
  for (const version of state.versions.filter((item) => approved.has(item.id) || item.id === state.candidateId)) {
    picker.append(new Option(`${modes[version.mode]} · ${version.id.slice(0, 7)}`, version.id));
  }
  picker.value = picker.querySelector(`option[value="${previousChoice}"]`) ? previousChoice : (state.candidateId || "");
  picker.disabled = locked || !approved.size;
  $("choose-candidate").disabled = picker.disabled || !picker.value;
  $("candidate-help").textContent = locked ? "Versión fijada. Ya empezaste la validación."
    : (state.candidateId ? "Candidata guardada. Puedes evaluarla en el grupo Validación." : "Aprueba un resultado para elegir su método y prompt.");
}

function render() {
  const runs = history();
  const holdoutCount = state.photos.filter((photo) => photo.cohort === "holdout").length;
  const { billing, config } = state;
  $("connection").textContent = billing.live ? "Gemini activo" : "Simulación local";
  $("photo-count").textContent = state.photos.length;
  $("holdout-count").textContent = `${holdoutCount} de ${config.holdoutTarget}`;
  $("spent").textContent = usd(billing.estimatedMicros);
  $("budget").textContent = billing.live ? `Tope estimado ${usd(billing.budgetMicros)}` : "Sin llamadas a Gemini";
  $("cohort-help").textContent = cohort === "tuning" ? "Añade las fotos con las que vas a comparar los tres métodos."
    : `Reserva unas ${config.holdoutTarget} fotos distintas para probar el método y prompt elegidos.`;
  renderGallery(runs);
  renderBatch(runs);
  renderCandidate(runs);
  controls();
}

async function load() {
  const next = await api("/api/lab");
  if (JSON.stringify(state) !== JSON.stringify(next)) {
    state = next;
    render();
  }
  clearTimeout(timer);
  if (state.batches.at(-1)?.runs.some((run) => run.status === "running")) {
    timer = setTimeout(() => load().catch((error) => notice(error.message, true)), 900);
  }
}

for (const button of document.querySelectorAll("[data-cohort]")) {
  button.addEventListener("click", () => {
    cohort = button.dataset.cohort;
    selected.clear();
    for (const peer of document.querySelectorAll("[data-cohort]")) peer.setAttribute("aria-pressed", String(peer === button));
    updatePrompt();
    render();
  });
}

$("files").addEventListener("change", async () => {
  const targetCohort = cohort;
  const errors = [];
  busy = true;
  controls();
  for (const file of $("files").files) {
    const params = new URLSearchParams({ name: file.name, cohort: targetCohort });
    try {
      await api(`/api/photos?${params}`, { method: "POST", body: file });
    } catch (error) {
      errors.push(`${file.name}: ${error.message}`);
    }
  }
  $("files").value = "";
  busy = false;
  try {
    await load();
    if (errors.length) notice(errors.join(" · "), true);
  } catch (error) {
    notice(error.message, true);
  }
  controls();
});

$("mode").addEventListener("change", () => {
  tuningMode = $("mode").value;
  updatePrompt();
  controls();
});
$("prompt").addEventListener("input", () => { edits[$("mode").value] = $("prompt").value; });
$("candidate").addEventListener("change", () => { $("choose-candidate").disabled = !$("candidate").value; });
$("zoom").addEventListener("change", () => { $("comparison").dataset.zoom = $("zoom").value; });

$("choose-candidate").addEventListener("click", async () => {
  try {
    await post("/api/candidate", { versionId: $("candidate").value });
    await load();
    updatePrompt();
  } catch (error) {
    notice(error.message, true);
  }
});

$("batch-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  busy = true;
  controls();
  try {
    await post("/api/batches", { photoIds: [...selected], mode: $("mode").value, prompt: $("prompt").value, cohort });
    selected.clear();
    await load();
    notice("Tanda iniciada.");
  } catch (error) {
    notice(error.message, true);
  } finally {
    busy = false;
    controls();
  }
});

load().then(updatePrompt).catch((error) => notice(error.message, true));
