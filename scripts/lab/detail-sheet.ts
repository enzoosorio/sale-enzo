import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import sharp from "sharp";
import { backdropShare, fillEnclosedHoles } from "@/lib/capture/imageOps";
import { residualBackdrop } from "@/lib/capture/backdropKey";
import { makeLocalRenditions } from "@/lib/capture/localRenditions";

const CELL = 340;
const ZOOM = 340;

const checker = (w: number, h: number) =>
  sharp({ create: { width: w, height: h, channels: 3, background: "#ff4fd8" } }).png().toBuffer();

/** Flattens an RGBA raw buffer onto magenta so leftover green is unmistakable. */
async function flat(raw: Buffer, w: number, h: number) {
  const bg = await checker(w, h);
  return sharp(bg).composite([{ input: raw, raw: { width: w, height: h, channels: 4 } }]).removeAlpha().raw().toBuffer();
}

async function main() {
  const [maskDir, out, ...ids] = process.argv.slice(2);
  const rows: Buffer[] = [];
  const report: Record<string, unknown>[] = [];
  for (const id of ids) {
    const jpg = await readFile(join(maskDir, `${id}.jpg`));
    const png = await readFile(join(maskDir, `${id}.png`));
    const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const { width: w, height: h } = info;

    // BEFORE: the logic as merged (12 % threshold, enclosed holes refilled, no colour key).
    const thumb = await sharp(jpg).resize(256, 256, { fit: "inside" }).ensureAlpha().raw().toBuffer();
    const oldCuts = backdropShare(new Uint8ClampedArray(thumb)) >= 0.12;
    const before = new Uint8ClampedArray(data);
    let beforeRgba: Buffer;
    if (oldCuts) {
      const rgb = await sharp(jpg).removeAlpha().raw().toBuffer();
      fillEnclosedHoles(before, w, h, rgb);
      beforeRgba = Buffer.from(before);
    } else {
      beforeRgba = await sharp(jpg).ensureAlpha().raw().toBuffer();
    }

    // AFTER: the real pipeline, with BiRefNet's answer replayed from cache.
    const result = await makeLocalRenditions(jpg, "detail", async () => new Uint8Array(png).buffer as ArrayBuffer);
    const afterImg = await sharp(result.full).resize(w, h, { fit: "fill" }).ensureAlpha().raw().toBuffer();

    const original = await sharp(jpg).ensureAlpha().raw().toBuffer();
    const pick = (b: Buffer) => residualBackdrop(new Uint8ClampedArray(b));
    report.push({
      id,
      originalGreen: +backdropShare(new Uint8ClampedArray(thumb)).toFixed(4),
      oldTreatment: oldCuts ? "cutout" : "web-only",
      beforeResidual: +pick(beforeRgba).toFixed(4),
      afterResidual: +pick(afterImg).toFixed(4),
      afterQuality: result.fields.cutout_quality ? (result.fields.cutout_quality as { verdict: string; reasons: string[] }) : null,
      needsReview: result.fields.needs_review,
    });

    // Zoom on the tile (of a 4x4 grid) where the BEFORE result keeps the most backdrop green.
    const grid = 4;
    let best = { x: 0, y: 0, n: -1 };
    for (let gy = 0; gy < grid; gy++) {
      for (let gx = 0; gx < grid; gx++) {
        let n = 0;
        for (let y = Math.floor((gy * h) / grid); y < Math.floor(((gy + 1) * h) / grid); y += 3) {
          for (let x = Math.floor((gx * w) / grid); x < Math.floor(((gx + 1) * w) / grid); x += 3) {
            const o = (y * w + x) * 4;
            if (beforeRgba[o + 3] > 128 && beforeRgba[o + 1] - Math.max(beforeRgba[o], beforeRgba[o + 2]) >= 20) n++;
          }
        }
        if (n > best.n) best = { x: gx, y: gy, n };
      }
    }
    const region = { left: Math.floor((best.x * w) / grid), top: Math.floor((best.y * h) / grid), width: Math.floor(w / grid), height: Math.floor(h / grid) };

    const cell = async (raw: Buffer, size: number, crop?: typeof region) => {
      const flatRaw = await flat(raw, w, h);
      let img = sharp(flatRaw, { raw: { width: w, height: h, channels: 3 } });
      if (crop) img = img.extract(crop);
      return img.resize(size, size, { fit: "contain", background: "#222" }).jpeg({ quality: 88 }).toBuffer();
    };
    const cells = await Promise.all([
      cell(original, CELL), cell(beforeRgba, CELL), cell(afterImg, CELL),
      cell(beforeRgba, ZOOM, region), cell(afterImg, ZOOM, region),
    ]);
    const row = await sharp({ create: { width: CELL * 5, height: CELL, channels: 3, background: "#222" } })
      .composite(cells.map((input, i) => ({ input, left: i * CELL, top: 0 }))).jpeg({ quality: 85 }).toBuffer();
    rows.push(row);
  }
  const sheet = await sharp({ create: { width: CELL * 5, height: CELL * rows.length, channels: 3, background: "#222" } })
    .composite(rows.map((input, i) => ({ input, left: 0, top: i * CELL }))).jpeg({ quality: 85 }).toBuffer();
  await writeFile(out, sheet);
  await writeFile(out.replace(/\.jpg$/, ".json"), JSON.stringify(report, null, 1));
  console.table(report.map((r) => ({ ...r, afterQuality: JSON.stringify(r.afterQuality) })));
}
main();
