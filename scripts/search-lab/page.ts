import type { Garment } from "./garments";
import type { GeminiResult, Link, VisionResult } from "./providers";

export type Outcome<T> = (T & { milliseconds: number }) | { error: string; milliseconds: number };

export interface Row {
  garment: Garment;
  vision?: Outcome<Omit<VisionResult, "raw">>;
  visionCutout?: Outcome<Omit<VisionResult, "raw">>;
  gemini?: Outcome<Omit<GeminiResult, "raw"> & { links: Link[] }>;
}

const escape = (value: string) => value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
const link = (url: string, label: string) => /^https?:\/\//i.test(url)
  ? `<a href="${escape(url)}" target="_blank" rel="noreferrer">${escape(label || url)}</a>`
  : escape(label || url);
const thumb = (url: string) => /^https?:\/\//i.test(url)
  ? `<a href="${escape(url)}" target="_blank" rel="noreferrer"><img class="thumb" loading="lazy" referrerpolicy="no-referrer" src="${escape(url)}"></a>`
  : "";

function visionColumn(title: string, outcome: Row["vision"]) {
  if (!outcome) return "";
  if ("error" in outcome) return `<section><h3>${title}</h3><p class="error">${escape(outcome.error)}</p></section>`;
  const pages = outcome.pages.slice(0, 8).map((page) =>
    `<li>${page.image ? thumb(page.image) : ""} ${link(page.url, page.title)}${page.full ? " (imagen completa)" : ""}</li>`).join("");
  return `<section><h3>${title} · ${(outcome.milliseconds / 1000).toFixed(1)} s</h3>
<p><b>Mejor suposición:</b> ${escape(outcome.labels.join(", ") || "—")}</p>
<p><b>Entidades:</b> ${escape(outcome.entities.slice(0, 8).map((item) => item.name).join(", ") || "—")}</p>
<p><b>Páginas con la imagen:</b> ${outcome.pages.length}</p><ul>${pages}</ul>
<p><b>Imágenes parecidas:</b> ${outcome.similarImages.length}</p><div>${outcome.similarImages.slice(0, 8).map(thumb).join("")}</div></section>`;
}

function geminiColumn(outcome: Row["gemini"]) {
  if (!outcome) return "";
  if ("error" in outcome) return `<section><h3>Gemini + Search</h3><p class="error">${escape(outcome.error)}</p></section>`;
  const { answer } = outcome;
  const links = outcome.links.map((item) => `<li>HTTP ${item.status} · ${link(item.finalUrl, item.title || item.url)}</li>`).join("");
  const sources = outcome.sources.map((item) => `<li>${link(item.url, item.title)}</li>`).join("");
  return `<section><h3>Gemini + Search · ${(outcome.milliseconds / 1000).toFixed(1)} s · US$ ${outcome.costUsd.toFixed(4)}</h3>
<p><b>${escape(answer.match)}</b> (${answer.confidence}) · ${escape([answer.brand, answer.productName, answer.styleCode, answer.color].filter(Boolean).join(" · "))}</p>
<p>${escape(answer.evidence)}</p>
<p><b>Enlaces que escribió el modelo:</b></p><ul>${links || "<li>ninguno</li>"}</ul>
<p><b>Fuentes de la búsqueda:</b></p><ul>${sources || "<li>ninguna</li>"}</ul>
<p><b>Búsquedas:</b> ${escape(outcome.queries.join(" | ") || "—")}</p>
${outcome.searchSuggestions ? `<iframe sandbox="allow-popups" srcdoc="${escape(outcome.searchSuggestions)}"></iframe>` : ""}</section>`;
}

export function page(rows: Row[]) {
  return `<!doctype html><html lang="es"><meta charset="utf-8"><title>search-lab</title>
<style>
body{font:14px/1.4 system-ui,sans-serif;margin:24px;background:#fff;color:#111}
article{display:grid;grid-template-columns:240px repeat(3,minmax(0,1fr));gap:16px;border-top:2px solid #ccc;padding:16px 0}
article>div img{width:100%} .thumb{width:72px;height:72px;object-fit:cover;vertical-align:middle;margin:2px}
ul{padding-left:16px} a{word-break:break-word} .error{color:#b00} iframe{width:100%;height:60px;border:0}
</style>
<h1>search-lab: resultados sin evaluar</h1>
${rows.map((row) => `<article id="${escape(row.garment.folder.slice(0, 3))}"><div><h2>${escape(row.garment.folder.slice(0, 3))} · ${escape(row.garment.category)}</h2>
<img src="entradas/${escape(row.garment.folder)}.jpg"><p>${escape(row.garment.note)}</p></div>
${visionColumn("Vision (foto)", row.vision)}${visionColumn("Vision (recorte)", row.visionCutout)}${geminiColumn(row.gemini)}</article>`).join("\n")}
</html>`;
}
