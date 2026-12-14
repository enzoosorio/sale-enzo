import "server-only";
import sharp from "sharp";
import { applyBackdropKey, keyBackdrop } from "./backdropKey";
import { alphaBoundingBox, assessCutout, dominantColors, fillEnclosedHoles } from "./imageOps";

export function prepareCutoutInput(bytes: Uint8Array) {
  return sharp(bytes).rotate().resize(2048, 2048, { fit: "inside", withoutEnlargement: true })
    .jpeg({ quality: 92 }).toBuffer();
}

export interface CutoutOptions {
  /** Close-ups keep the whole frame (transparent where the backdrop was) instead of cropping to the subject. */
  keepFrame?: boolean;
  /** The image the cutout came from: lets holes inside the subject get their original pixels back. */
  source?: Uint8Array;
}

export async function encodeServerCutout(png: ArrayBuffer, options: CutoutOptions = {}) {
  const { data, info } = await sharp(png).toColourspace("srgb").ensureAlpha().raw()
    .toBuffer({ resolveWithObject: true });
  const { width, height } = info;
  if (options.keepFrame) {
    const rgb = options.source
      ? await sharp(options.source).resize(width, height, { fit: "fill" }).removeAlpha().raw().toBuffer()
      : undefined;
    const rgba = new Uint8ClampedArray(data.buffer, data.byteOffset, data.length);
    fillEnclosedHoles(rgba, width, height, rgb);
    // BiRefNet keeps backdrop that the garment encloses; the backdrop is a known green, so key it out by colour.
    const key = keyBackdrop(rgba, width, height);
    if (key.share > 0) applyBackdropKey(rgba, width, height, key);
  }
  const raw = sharp(data, { raw: { width, height, channels: 4 } });
  const scan = await raw.clone().resize(512, 512, { fit: "inside", withoutEnlargement: true })
    .toBuffer({ resolveWithObject: true });
  const quality = assessCutout(new Uint8ClampedArray(scan.data), scan.info.width, scan.info.height, { closeUp: options.keepFrame });
  const whole = { x: 0, y: 0, width, height };
  const box = options.keepFrame ? whole : (alphaBoundingBox(new Uint8ClampedArray(data), width, height) ?? whole);
  const cropped = raw.extract({ left: box.x, top: box.y, width: box.width, height: box.height });
  const [full, web, thumb] = await Promise.all([
    cropped.clone().webp({ quality: 90 }).toBuffer(),
    cropped.clone().resize(1600, 1600, { fit: "inside", withoutEnlargement: true }).webp({ quality: 80 }).toBuffer(),
    cropped.clone().resize(128, 128, { fit: "inside", withoutEnlargement: true }).toBuffer({ resolveWithObject: true }),
  ]);
  return {
    full,
    web,
    fields: {
      width: box.width,
      height: box.height,
      bytes_cutout: full.byteLength,
      bytes_web: web.byteLength,
      dominant_colors: dominantColors(new Uint8ClampedArray(thumb.data), thumb.info.width),
      cutout_quality: quality,
      needs_review: quality.verdict !== "ok",
    },
  };
}
