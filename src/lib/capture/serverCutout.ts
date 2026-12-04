import "server-only";
import sharp from "sharp";
import { alphaBoundingBox, assessCutout, dominantColors } from "./imageOps";

export function prepareCutoutInput(bytes: Uint8Array) {
  return sharp(bytes).rotate().resize(2048, 2048, { fit: "inside", withoutEnlargement: true })
    .jpeg({ quality: 92 }).toBuffer();
}

export async function encodeServerCutout(png: ArrayBuffer) {
  const { data, info } = await sharp(png).toColourspace("srgb").ensureAlpha().raw()
    .toBuffer({ resolveWithObject: true });
  const { width, height } = info;
  const raw = sharp(data, { raw: { width, height, channels: 4 } });
  const scan = await raw.clone().resize(512, 512, { fit: "inside", withoutEnlargement: true })
    .toBuffer({ resolveWithObject: true });
  const quality = assessCutout(new Uint8ClampedArray(scan.data), scan.info.width, scan.info.height);
  const box = alphaBoundingBox(new Uint8ClampedArray(data), width, height) ?? { x: 0, y: 0, width, height };
  const cropped = raw.extract({ left: box.x, top: box.y, width: box.width, height: box.height });
  const [full, web, thumb] = await Promise.all([
    cropped.clone().webp({ quality: 90 }).toBuffer(),
    cropped.clone().resize(1600, 1600, { fit: "inside", withoutEnlargement: true }).webp({ quality: 80 }).toBuffer(),
    cropped.clone().resize(96, 96, { fit: "inside", withoutEnlargement: true }).toBuffer(),
  ]);
  return {
    full,
    web,
    fields: {
      width: box.width,
      height: box.height,
      bytes_cutout: full.byteLength,
      bytes_web: web.byteLength,
      dominant_colors: dominantColors(new Uint8ClampedArray(thumb)),
      cutout_quality: quality,
      needs_review: quality.verdict !== "ok",
    },
  };
}
