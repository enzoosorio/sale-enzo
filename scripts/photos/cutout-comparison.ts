import { fork } from "node:child_process";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { makeLocalRenditions } from "@/lib/capture/localRenditions";
import { CUTOUT_ENGINES, sourceBytes } from "./local-tools";
import type { ComparisonRequest, ComparisonResult } from "./compare-engine";

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (char) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char] ?? char);

function compareInOwnProcess(request: ComparisonRequest): Promise<ComparisonResult[]> {
  return new Promise((resolve) => {
    // The two model packages use different native ONNX libraries on Windows.
    const worker = fork(fileURLToPath(new URL("./compare-engine.ts", import.meta.url)));
    let results: ComparisonResult[] | undefined;
    const failure = (error: string) => resolve(request.files.map(() => ({ engine: request.engine, error })));
    worker.once("message", (value: ComparisonResult[]) => { results = value; });
    worker.once("error", (error) => failure(error.message));
    worker.once("exit", (code, signal) => {
      if (code === 0 && results) resolve(results);
      else failure(`El proceso del motor terminó antes de devolver resultados (${code ?? signal}).`);
    });
    worker.send(request, (error) => {
      if (error) failure(error.message);
    });
  });
}

export async function compareCutouts(input: string, output: string, toolsDir: string) {
  const names = (await readdir(input, { withFileTypes: true }))
    .filter((entry) => entry.isFile() && /\.(?:jpe?g|png|webp|avif|hei[cf])$/i.test(entry.name))
    .map((entry) => entry.name).sort().slice(0, 10);
  if (!names.length) throw new Error("La carpeta de comparación no contiene fotos compatibles.");
  // Require a new destination so previous results stay available for comparison.
  await mkdir(output);
  const files = names.map((file) => join(input, file));
  const engines: ComparisonResult[][] = [];
  for (const engine of CUTOUT_ENGINES) {
    engines.push(await compareInOwnProcess({ engine, files, output, toolsDir }));
  }

  const records = [];
  for (const [index, file] of names.entries()) {
    let original = "";
    let originalError: string | undefined;
    try {
      const bytes = await sourceBytes(await readFile(files[index]), file, toolsDir);
      const preview = await makeLocalRenditions(bytes, "detail", async () => {
        throw new Error("El original de referencia debe conservar su encuadre.");
      });
      original = `${index + 1}-original.webp`;
      await writeFile(join(output, original), preview.web);
    } catch (cause) {
      originalError = cause instanceof Error ? cause.message : String(cause);
    }
    records.push({ file, original, originalError, photos: engines.map((rows) => rows[index]) });
  }
  const comparison = records.map(({ file, original, originalError, photos }) => `<section><h2>${escapeHtml(file)}</h2><div>
    <figure>${originalError ? `<p>${escapeHtml(originalError)}</p>` : `<a href="${original}"><img src="${original}" alt="Original"></a>`}<figcaption>Original</figcaption></figure>
    ${photos.map((photo) => `<figure>${"result" in photo
      ? `<a href="${photo.result}"><img src="${photo.result}" alt="Recorte ${photo.engine}"></a>`
      : `<p>${escapeHtml(photo.error)}</p>`}
      <figcaption>${photo.engine}${"result" in photo && photo.quality ? ` · ${escapeHtml(photo.quality.verdict)} · ${photo.milliseconds} ms` : ""}</figcaption></figure>`).join("")}
    </div></section>`).join("");
  await writeFile(join(output, "contactos.html"), `<!doctype html><html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
    <title>Comparación de recortes</title><style>
    body{margin:2rem auto;padding:0 1rem;max-width:78rem;background:#faf8f4;color:#212521;font:1rem system-ui}
    section{border-top:1px solid #bcbfb8;padding:1rem 0}section div{display:grid;grid-template-columns:repeat(auto-fit,minmax(12rem,1fr));gap:1rem}
    figure{margin:0}img{width:100%;height:17rem;object-fit:contain;background:#e6e9e4}figcaption{padding:.5rem 0}
    </style><h1>Comparación de recortes</h1><p>${names.length} fotos procesadas</p>${comparison}</html>`);
  await writeFile(join(output, "resultados.json"), JSON.stringify(records, null, 2));
  return records.every((record) => !record.originalError && record.photos.every((photo) => "result" in photo));
}
