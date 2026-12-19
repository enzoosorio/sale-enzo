import { copyFile, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import sharp from "sharp";
import {
  applyProtectedIron, boxesInCutout, extractIronGuide, prepareIronInput,
} from "../../../src/lib/retouch/protectedIron";
import type { ProtectionBox } from "../../../src/lib/retouch/types";

const out = join(process.cwd(), "ingest", "iron-lab", "s7");
const results = join(out, "results");
const cached = join(process.env.S7_ROOT!, "ingest", "iron-lab", "real", "tanda-02");
const models: Array<{ id: string; name: string; inputRate: number; textRate: number; local?: boolean }> = [
  { id: "gemini-3.1-flash-lite-image", name: "Flash Lite Image", inputRate: .25, textRate: 1.5 },
  { id: "gemini-nano-banana-2.1", name: "Nano Banana 2.1", inputRate: 1.5, textRate: 7.5 },
  { id: "flux-kontext", name: "FLUX Kontext Q4", inputRate: 0, textRate: 0, local: true },
  { id: "qwen-edit-2511", name: "Qwen Edit 2511 Q2", inputRate: 0, textRate: 0, local: true },
  { id: "qwen-bf16", name: "Qwen Edit 2511 BF16 (A40)", inputRate: 0, textRate: 0, local: true },
  { id: "flux2-klein-4b", name: "FLUX.2 Klein 4B (A40)", inputRate: 0, textRate: 0, local: true },
];
const samples: Array<{
  id: string; image: string; baseline: string; run?: string;
  zones?: ProtectionBox[]; roi: ProtectionBox; zoom: ProtectionBox; batch?: string; only?: string[];
}> = [
  {
    id: "SE-0056", image: join(out, "SE-0056.cutout.webp"), baseline: join(out, "SE-0056.baseline.webp"),
    zones: [[176,454,241,539],[62,415,163,617],[49,245,135,410],[98,142,184,276],[145,48,225,161],[174,0,262,66],[41,597,125,741],[85,720,163,805],[136,777,216,925],[180,902,295,1000]],
    roi: [480,310,785,685], zoom: [60,393,272,640],
  },
  {
    id: "SE-0057", image: join(out, "SE-0057.cutout.webp"), baseline: join(out, "SE-0057.baseline.webp"),
    zones: [[83,451,146,550],[159,584,212,692],[866,106,906,189]],
    roi: [340,300,775,700], zoom: [75,437,255,710],
  },
  {
    id: "IMG-1588", image: join(cached, "feeb5de5bf476060b62cc022cb81c5885039dfaf9de685cc6250c8178a8e94db.cutout.webp"),
    baseline: join(cached, "../tanda-02-validacion/1588-h.webp"),
    run: "5ba70d06-db6f-41ce-a7b2-06a8a5479491", roi: [430,335,745,665], zoom: [390,235,820,765],
  },
  {
    id: "IMG-1590", image: join(cached, "2f1e988d4b86be091af989d12a2e77ea6689da91caa8421f85bc01c4ee12c8e0.cutout.webp"),
    baseline: join(cached, "../tanda-02-s3-luz/1590-h.webp"),
    run: "80c26e1d-f62a-4776-ab65-14742724cc1e", roi: [455,340,765,670], zoom: [125,275,420,720],
  },
  ...([
    ["IMG-1635", "7bf8e213c2fc947deeedda6c671e28f02a7b1d456b7d099724457ecd1200a750", "7f767727-9eb0-4a79-a2e6-9031582481c1", [620,200,900,800], [60,200,560,800]],
    ["IMG-1655", "1630dec5e718cb41821c9b296ec64a76f7511c41b8e1b26dc2d7aaebebb64af3", "76f67217-82d2-4897-9749-1e5c79546286", [300,300,780,720], [120,420,330,780]],
    ["IMG-1623", "ffb3c11dc00cec2c4091ea996e3b5bf94f5a25b6c7c6be104fb6992ec8f381c9", "9afcafed-1157-4466-9e9a-c446d07eeb8e", [350,250,780,750], [80,500,300,800]],
    ["IMG-1579", "2bc0fd0487a4be161b0615bd2e421022d3f449028a7bd8cef8c8bb2fef5ea024", "b6abcf66-e399-4e7b-9353-d592d0646768", [350,330,800,660], [60,400,300,750]],
    ["IMG-1639", "70c46dd3d7c0321c6eae68b4a336ee8a5c9909992d06bb0d4d1a4e4862d7f112", "b1390ad6-0704-44fe-8ffd-fa752c38708d", [480,250,860,700], [200,300,560,800]],
    ["IMG-1600", "97e86bf87f7bebb0fd7f7c6ae6d251d2fcc3a6b02898fc332f5e80efa0c32da7", "69d95b32-41f7-418c-8e7d-27ccbadf0e36", [560,250,880,720], [100,250,560,750]],
    ["IMG-1675", "04e52f2c3d92a08c85ecfa1717ed4a7e46f4886b3196aefa2397f84bbfd93e10", "236b82be-ed41-421d-8b4d-a63c994fdd36", [350,250,720,700], [170,550,360,800]],
  ] as Array<[string, string, string, ProtectionBox, ProtectionBox]>).map(([id, file, run, roi, zoom]) => ({
    id, image: join(cached, file + ".cutout.webp"), baseline: "", run, roi, zoom, batch: id,
    only: ["gemini-nano-banana-2.1", "qwen-edit-2511", "qwen-bf16", "flux2-klein-4b"],
  })),
];

function measure(original: Buffer, final: Buffer, width: number, height: number, boxes: ProtectionBox[], roi: ProtectionBox) {
  let protectedPixels = 0;
  let protectedChanges = 0;
  let alphaChanges = 0;
  let opaque = 0;
  let chromaDelta = 0;
  let chromaCount = 0;
  let roiN = 0;
  let sumBefore = 0;
  let squareBefore = 0;
  let sumAfter = 0;
  let squareAfter = 0;
  const contains = ([y0, x0, y1, x1]: ProtectionBox, y: number, x: number) => y >= y0 && x >= x0 && y < y1 && x < x1;
  for (let y = 0; y < height; y++) {
    const Y = 1000 * (y + .5) / height;
    for (let x = 0; x < width; x++) {
      const X = 1000 * (x + .5) / width;
      const i = 4 * (y * width + x);
      if (original[i+3] !== final[i+3]) alphaChanges++;
      if (original[i+3] < 240) continue;
      opaque++;
      const rgbChanged = original[i] !== final[i] || original[i+1] !== final[i+1] || original[i+2] !== final[i+2];
      if (boxes.some(box => contains(box, Y, X))) {
        protectedPixels++;
        if (rgbChanged) protectedChanges++;
      }
      const aSum = original[i] + original[i+1] + original[i+2];
      const bSum = final[i] + final[i+1] + final[i+2];
      if (aSum && bSum) {
        chromaCount++;
        chromaDelta += Math.abs(original[i]/aSum - final[i]/bSum)
          + Math.abs(original[i+1]/aSum - final[i+1]/bSum)
          + Math.abs(original[i+2]/aSum - final[i+2]/bSum);
      }
      if (contains(roi, Y, X)) {
        const a = .2126 * original[i] + .7152 * original[i+1] + .0722 * original[i+2];
        const b = .2126 * final[i] + .7152 * final[i+1] + .0722 * final[i+2];
        roiN++;
        sumBefore += a;
        squareBefore += a*a;
        sumAfter += b;
        squareAfter += b*b;
      }
    }
  }
  const contrastBefore = Math.sqrt(squareBefore/roiN - (sumBefore/roiN)**2);
  const contrastAfter = Math.sqrt(squareAfter/roiN - (sumAfter/roiN)**2);
  return {
    protectedPixels, protectedChanges, opaque, alphaChanges,
    chromaDeltaPct: 100 * chromaDelta / chromaCount / 2,
    roiN, contrastBefore, contrastAfter, contrastReductionPct: 100 * (1 - contrastAfter/contrastBefore),
  };
}

async function zoom(path: string, area: ProtectionBox, to: string) {
  const source = sharp(path);
  const { width, height } = await source.metadata();
  const [y0, x0, y1, x1] = area;
  const left = Math.floor(width * x0/1000);
  const top = Math.floor(height * y0/1000);
  await source.extract({ left, top, width: Math.floor(width*x1/1000)-left, height: Math.floor(height*y1/1000)-top })
    .resize(440, 330, { fit: "inside" }).flatten({ background: "#808080" }).jpeg({ quality: 93 }).toFile(to);
}

// Gemini Batch API: 50 % of standard (input 0.75, text 3.75, image 15 USD / 1M tokens); latency is the whole batch wall time.
async function importBatch(id: string, prefix: string) {
  const dir = join(out, "batch");
  const meta = JSON.parse(await readFile(join(dir, "results.json"), "utf8"));
  const row = meta.rows.find((r: { id: string }) => r.id === id);
  if (!row || row.status !== "ok") { await writeFile(join(results, prefix + ".json"), JSON.stringify({ status: "error" })); return; }
  await copyFile(join(dir, id + ".guide.jpg"), join(results, prefix + ".guide.jpg"));
  const u = row.usage;
  const usd = (u.promptTokenCount * .75 + u.candidatesTokensDetails[0].tokenCount * 15 + (u.candidatesTokenCount - u.candidatesTokensDetails[0].tokenCount + u.thoughtsTokenCount) * 3.75) / 1e6;
  await writeFile(join(results, prefix + ".json"), JSON.stringify({ status: "ok", elapsedMs: meta.completedAt - meta.submittedAt, usdOverride: usd, batch: true }));
}

async function main() {
  const rows = [];
  const html = [];
  for (const sample of samples) {
    const image = await readFile(sample.image);
    const input = await prepareIronInput(image);
    const original = await sharp(image).toColourspace("srgb").ensureAlpha().raw().toBuffer();
    const unavailable = (path: string) => readFile(path).then(() => false, () => true);
    const boxes = sample.run
      ? boxesInCutout(JSON.parse(await readFile(join(cached, sample.run + ".boxes.json"), "utf8")), input)
      : sample.zones!;
    const stored = sample.id + ".original.webp";
    await writeFile(join(results, stored), image);
    await zoom(sample.image, sample.zoom, join(results, sample.id + ".original.zoom.jpg"));
    const panels: Array<{ name: string; file: string; detail: string; guide?: string; timing?: string }> = [
      { name: "Recorte", file: stored, detail: sample.id + ".original.zoom.jpg" },
    ];
    for (const model of models) {
      if (sample.only && !sample.only.includes(model.id)) continue;
      const prefix = sample.id + "." + model.id;
      if (sample.batch && model.id === "gemini-nano-banana-2.1") await importBatch(sample.id, prefix);
      const raw = await readFile(join(results, prefix + ".json"), "utf8").catch(() => "{}");
      const api = JSON.parse(raw);
      if (api.status !== "ok") {
        if (api.status || !model.local) rows.push({ id: sample.id, model: model.name, status: api.status ?? "pendiente" });
        continue;
      }
      const finalName = prefix + ".webp";
      const existing = join(results, finalName);
      if (await unavailable(existing)) {
        const guide = await extractIronGuide(await readFile(join(results, prefix + (model.local ? ".guide.png" : ".guide.jpg"))), input);
        const { pixels, width, height } = await applyProtectedIron(image, guide, boxes);
        await sharp(pixels, { raw: { width, height, channels: 4 } }).webp({ lossless: true }).toFile(existing);
      }
      const { data: pixels, info: { width, height } } = await sharp(existing).toColourspace("srgb")
        .ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      const detail = prefix + ".zoom.jpg";
      await zoom(join(results, finalName), sample.zoom, join(results, detail));
      const usage = api.usage;
      const imageTokens = usage?.output_tokens_by_modality.find((row: { modality: string }) => row.modality === "image")?.tokens ?? 0;
      const other = usage ? usage.total_output_tokens - imageTokens + usage.total_thought_tokens : 0;
      const usd = api.usdOverride ?? (usage ? (usage.total_input_tokens * model.inputRate + imageTokens * 30 + other * model.textRate) / 1e6 : null);
      const runtime = model.local ? {
        cold: api.cold, side: api.side, steps: api.steps, profile: api.profile ?? "lowvram", vramMiB: api.gpu_mib_peak,
        systemRamMiB: api.ram_system_mib_peak, processRamMiB: api.ram_comfy_mib_peak,
      } : {};
      rows.push({ id: sample.id, model: model.name, durationMs: api.elapsedMs ?? Math.round(api.elapsed_s * 1000), usd, ...runtime, boxCount: boxes.length,
        origin: sample.run ? "cachÃ©" : "manual", ...measure(original, pixels, width, height, boxes, sample.roi) });
      panels.push({ name: model.name + " Â· H", file: finalName, detail,
        guide: prefix + (model.local ? ".guide.png" : ".guide.jpg"),
        timing: model.local && api.gpu_mib_peak == null ? `${api.elapsed_s.toFixed(1)} s` : model.local ? `${api.elapsed_s.toFixed(1)} s Â· ${(api.gpu_mib_peak / 1024).toFixed(1)} GiB VRAM` : `${(api.elapsedMs / 1000).toFixed(2)} s`,
      });
    }
    if (!(await unavailable(sample.baseline))) {
      const base = sample.id + ".baseline.webp";
      const detail = sample.id + ".baseline.zoom.jpg";
      await writeFile(join(results, base), await readFile(sample.baseline));
      await zoom(sample.baseline, sample.zoom, join(results, detail));
      panels.push({ name: "Planchado anterior", file: base, detail });
    }
    html.push(`<section><h2>${sample.id}</h2><div class="row">${panels.map(({ name, file, detail, guide, timing }) =>
      `<figure><figcaption>${name}</figcaption><a href="${file}"><img alt="${name} â€” ${sample.id}" src="${file}"></a><a href="${detail}"><img class="detail" alt="Detalle â€” ${name}" src="${detail}"></a>${guide ? `<p class="run-info">${timing ?? ""}<br><a href="${guide}">GuÃ­a original del modelo</a></p>` : ""}</figure>`
    ).join("")}</div></section>`);
  }
  await writeFile(join(results, "metrics.json"), JSON.stringify(rows, null, 2));
  await writeFile(join(results, "comparativa.html"), `<!doctype html><html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>S7 Â· Comparativa de planchado</title><style>body{max-width:1380px;margin:32px auto;padding:0 20px;color:#262524;background:#f5f3ee;font:16px system-ui}h2{border-top:1px solid #bcb7ac;padding-top:16px}.row{display:grid;grid-template-columns:repeat(auto-fit,minmax(215px,1fr));gap:16px}figure{margin:0}figcaption{font-weight:650;margin:0 0 8px}img{box-sizing:border-box;display:block;width:100%;height:320px;object-fit:contain;background:#808080}img.detail{height:195px;margin-top:6px}section{margin-bottom:24px}</style><h1>S7 Â· Comparativa de planchado</h1><p>Gemini a 1K y ComfyUI local a 768 px y A40 a 1024 px. Todas las variantes nuevas usan la misma mezcla protegida H. Pulsa una imagen para abrirla.</p>${html.join("")}</html>`);
  for (const row of rows) console.log(JSON.stringify(row));
}
void main().catch((error) => { console.error(error); process.exitCode = 1; });


