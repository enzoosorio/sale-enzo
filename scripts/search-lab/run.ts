/**
 * Side by side test of "which product is this?" on 10 garments:
 * Cloud Vision Web Detection against Gemini with Google Search.
 * It sends photos to Google, so every real run needs --send.
 *
 *   npx tsx scripts/search-lab/run.ts                 plan only, nothing leaves the PC
 *   npx tsx scripts/search-lab/run.ts --send --check  one photo to each, to test the keys
 *   npx tsx scripts/search-lab/run.ts --send          all 10; finished calls are not repeated
 *
 * --root <dir>        folder that holds .env and ingest/ (default: current folder)
 * --skip-gemini       only Vision
 * --max-searches <n>  ask Gemini to stop at n searches (each one is billed)
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { config } from "dotenv";
import sharp, { type Sharp } from "sharp";
import { greenScreen } from "../../src/lib/capture/greenScreen";
import { GARMENTS, type Garment } from "./garments";
import { page, type Outcome, type Row } from "./page";
import { checkLink, gemini, PRICES, vision } from "./providers";

const { values } = parseArgs({
  options: {
    send: { type: "boolean", default: false },
    check: { type: "boolean", default: false },
    "skip-gemini": { type: "boolean", default: false },
    "max-searches": { type: "string" },
    root: { type: "string", default: "." },
    batch: { type: "string", default: "fotos-diciembre" },
  },
});
const root = resolve(values.root);
config({ path: join(root, ".env"), quiet: true });
const model = process.env.GEMINI_SEARCH_MODEL || "gemini-3.8-flash";
const out = join(root, "ingest", "search-lab");

const jpeg = (input: Sharp) => input
  .resize(1600, 1600, { fit: "inside", withoutEnlargement: true })
  .jpeg({ quality: 85 })
  .toBuffer(); // sharp drops EXIF (location included) unless asked to keep it

/** The garment on white, closer to a catalog photo than the green cloth. */
async function cutout(photo: Buffer) {
  const keyed = Buffer.from(await greenScreen(photo));
  return jpeg(sharp(await sharp(keyed).flatten({ background: "#ffffff" }).toBuffer()).trim({ threshold: 10 }));
}

/** Runs one call once: a saved result is reused so a rerun costs nothing. */
async function once<T extends object>(name: string, call: () => Promise<T>): Promise<Outcome<T>> {
  const file = join(out, "crudo", `${name}.json`);
  try {
    return JSON.parse(await readFile(file, "utf8")) as Outcome<T>;
  } catch {
    // not run yet
  }
  const start = performance.now();
  try {
    const result = await call();
    const outcome = { ...result, milliseconds: Math.round(performance.now() - start) };
    await writeFile(file, JSON.stringify(outcome, null, 2));
    console.log(`  ${name}: ok (${(outcome.milliseconds / 1000).toFixed(1)} s)`);
    return outcome;
  } catch (cause) {
    const error = cause instanceof Error ? cause.message : String(cause);
    console.log(`  ${name}: ERROR ${error}`);
    return { error, milliseconds: Math.round(performance.now() - start) };
  }
}

async function run(garment: Garment, keys: { vision: string; gemini: string }): Promise<Row> {
  const id = garment.folder;
  console.log(id);
  const photo = await jpeg(sharp(join(root, "ingest", values.batch, "prendas", id, "front.jpg")).rotate());
  await writeFile(join(out, "entradas", `${id}.jpg`), photo);
  const white = await cutout(photo);
  await writeFile(join(out, "entradas", `${id}.recorte.jpg`), white);
  return {
    garment,
    vision: await once(`${id}.vision`, () => vision(photo, keys.vision)),
    visionCutout: values.check ? undefined : await once(`${id}.vision-recorte`, () => vision(white, keys.vision)),
    gemini: values["skip-gemini"] ? undefined : await once(`${id}.gemini`, async () => {
      const result = await gemini(photo, keys.gemini, model, Number(values["max-searches"]) || undefined);
      const urls = [result.answer.url, ...result.answer.otherUrls].filter(Boolean).slice(0, 5);
      return { ...result, links: await Promise.all(urls.map(checkLink)) };
    }),
  };
}

async function main() {
  const selected = values.check ? GARMENTS.slice(0, 1) : GARMENTS;
  if (!values.send) {
    console.log(`Plan: ${GARMENTS.length} prendas (front.jpg, máximo 1600 px, sin metadatos).`);
    for (const item of GARMENTS) console.log(`  ${item.category.padEnd(13)} ${item.folder}`);
    console.log(`Vision: ${GARMENTS.length * 2} llamadas (foto y recorte), US$ ${(GARMENTS.length * 2 * PRICES.visionPerUnit).toFixed(2)} a precio de lista.`);
    console.log(`Gemini (${model}): ${GARMENTS.length} llamadas con Google Search.`);
    console.log("No se envió nada. Usa --send para ejecutar.");
    return;
  }
  const keys = { vision: process.env.CLOUD_VISION_API ?? "", gemini: process.env.GEMINI_API_KEY ?? "" };
  if (!keys.vision || !keys.gemini) throw new Error(`Faltan CLOUD_VISION_API o GEMINI_API_KEY en ${join(root, ".env")}`);
  await mkdir(join(out, "crudo"), { recursive: true });
  await mkdir(join(out, "entradas"), { recursive: true });

  const rows: Row[] = [];
  for (const garment of selected) rows.push(await run(garment, keys));
  // The full API payloads are already in crudo/; the summary files leave them out.
  const clean = JSON.stringify(rows, (key, value) => key === "raw" ? undefined : value, 2);
  await writeFile(join(out, "resultados.json"), clean);
  await writeFile(join(out, "resultados.html"), page(rows));
  const total = (pick: (row: Row) => Row["vision"] | Row["gemini"]) => rows.reduce((sum, row) => {
    const outcome = pick(row);
    return sum + (outcome && "costUsd" in outcome ? outcome.costUsd : 0);
  }, 0);
  console.log(`Costo a precio de lista: Vision US$ ${total((r) => r.vision) + total((r) => r.visionCutout)}, Gemini US$ ${total((r) => r.gemini).toFixed(4)}`);
  console.log(`Resultados: ${join(out, "resultados.html")}`);
}

main().catch((cause) => {
  console.error(cause instanceof Error ? cause.message : cause);
  process.exitCode = 1;
});
