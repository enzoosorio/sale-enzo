import { writeFile } from "node:fs/promises";
import { extname, join, posix } from "node:path";
import { sortForReview } from "@/lib/ingest/groupPhotos";
import {
  CONTACT_SHEET_FILE, GARMENTS_DIR, shotRoleFromFileName, UNASSIGNED_DIR, type BatchManifest, type ManifestPhoto,
} from "@/lib/ingest/manifest";
import { THUMB_DIR, writeJson } from "./workspace";

const html = (text: string) => text.replace(/[&<>"']/g, (char) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char] ?? char);
const link = (name: string) => name.split("/").map(encodeURIComponent).join("/");

export type BatchLayout = Awaited<ReturnType<typeof import("./workspace").readBatchLayout>>;

export async function writeReports(root: string, manifest: BatchManifest, layout: BatchLayout) {
  const photos = sortForReview(manifest.photos);
  const formats: Record<string, number> = {};
  const orientations: Record<string, number> = {};
  for (const photo of photos) {
    const format = extname(photo.originalName).toLowerCase();
    formats[format] = (formats[format] ?? 0) + 1;
    const orientation = photo.width === null || photo.height === null ? "desconocida"
      : photo.width === photo.height ? "cuadrada" : photo.width > photo.height ? "horizontal" : "vertical";
    orientations[orientation] = (orientations[orientation] ?? 0) + 1;
  }
  const captureDates = photos.flatMap((photo) => photo.capturedLocal ?? photo.capturedAt ?? []).sort();
  const unassigned = photos.filter((photo) => layout.locations.get(photo)?.startsWith(`${UNASSIGNED_DIR}/`));
  const missing = photos.filter((photo) => !layout.locations.has(photo));
  const summary = {
    total: photos.length, formats, orientations, converted: photos.filter((photo) => photo.width !== null).length,
    captureDates: { count: captureDates.length, first: captureDates[0] ?? null, last: captureDates.at(-1) ?? null },
    described: photos.filter((photo) => photo.description).length, garments: layout.folderNames.length,
    unassigned: unassigned.length, missing: missing.map((photo) => photo.originalName), untracked: layout.untracked,
    errors: photos.filter((photo) => photo.error).map((photo) => ({ file: photo.originalName, error: photo.error })),
    ignored: manifest.ignoredEntries ?? [],
  };
  const figure = (photo: ManifestPhoto) => {
    const path = layout.locations.get(photo);
    const role = path ? shotRoleFromFileName(posix.basename(path)) : null;
    const preview = path && photo.width !== null
      ? `<a href="${link(path)}"><img loading="lazy" src="${THUMB_DIR}/${photo.sha256}.webp" alt="${html(photo.originalName)}"></a>`
      : "<p>Vista previa no disponible</p>";
    const description = photo.description;
    const note = photo.error ?? photo.unassignedReason;
    return `<figure>${preview}<figcaption><strong>${html(photo.originalName)}</strong>
      ${role ? `<span>${role}</span>` : ""}${description ? `<span>${html([description.garmentType, description.brand, description.mainColor].filter(Boolean).join(" · "))}</span>` : ""}
      ${note ? `<small>${html(note)}</small>` : ""}</figcaption></figure>`;
  };
  const section = (title: string, items: ManifestPhoto[], notes: string[] = []) => `<section>
    <h2>${html(title)} · ${items.length}</h2>${notes.map((note) => `<p>${html(note)}</p>`).join("")}
    <div class="photos">${items.map(figure).join("")}</div></section>`;
  const sections = layout.folderNames.map((folder) => section(folder,
    photos.filter((photo) => layout.locations.get(photo)?.startsWith(`${GARMENTS_DIR}/${folder}/`)),
    manifest.garments.find((garment) => garment.folder === folder)?.doubts));
  if (unassigned.length) sections.push(section("Sin asignar", unassigned));
  if (missing.length) sections.push(section("Fotos fuera de las carpetas del lote", missing));
  const unmatched = layout.untracked.length ? `<section><h2>Archivos fuera del inventario</h2><ul>
    ${layout.untracked.map((path) => `<li><a href="${link(path)}">${html(path)}</a></li>`).join("")}</ul></section>` : "";
  await writeJson(join(root, "inventario.json"), summary);
  await writeFile(join(root, CONTACT_SHEET_FILE), `<!doctype html><html lang="es"><meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1"><title>${html(manifest.batch)} · Contactos</title>
    <style>
    body{max-width:80rem;margin:2rem auto;padding:0 1.25rem;background:#faf8f4;color:#252c27;font:1rem system-ui} h1{font:2.5rem Georgia}
    h2{font-size:1.13rem}section{border-top:1px solid #c6cabf;padding:.5rem 0 1.4rem}.photos{display:grid;gap:1rem;grid-template-columns:repeat(auto-fill,minmax(10rem,1fr))}
    figure{margin:0;min-width:0}img{width:100%;height:11rem;object-fit:contain;background:#e4e9e1;border-radius:.25rem}
    figcaption{font-size:.83rem;overflow-wrap:anywhere}figcaption span,figcaption small{display:block}figcaption small{color:#77410b}
    a:focus-visible{outline:3px solid #175b41;outline-offset:.15rem}</style>
    <main><h1>${html(manifest.batch)}</h1><p>${summary.total} fotos · ${summary.described} descritas · ${summary.garments} prendas · ${summary.unassigned} sin asignar</p>
    <p><a href="inventario.json">Inventario JSON</a></p>${sections.join("")}${unmatched}</main></html>`);
  return summary;
}
