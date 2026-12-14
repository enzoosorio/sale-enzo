import sharp from "sharp";
import { dominantColors } from "@/lib/capture/imageOps";
import { lightGain } from "./lightGain";
import { IRON_PRESETS, type IronStrength, type IronTuning } from "./tuning";

export type { IronStrength, IronTuning } from "./tuning";
import type { ProtectionBox } from "./types";

const GUIDE_SIDE = 1280;
const GUIDE_MARGIN = 64;
const BACKGROUND = { r: 128, g: 128, b: 128 };
const MAX_INPUT_PIXELS = 4096 ** 2;
// The light field keeps a dozen float planes in memory; beyond this the retouch should downscale first.
const MAX_IRON_PIXELS = 9_000_000;

export async function prepareIronInput(cutout: Uint8Array) {
  const image = sharp(cutout, { limitInputPixels: MAX_INPUT_PIXELS });
  const { width, height, hasAlpha } = await image.metadata();
  if (!hasAlpha) throw new Error("La foto necesita un recorte con transparencia");
  const scale = (GUIDE_SIDE - GUIDE_MARGIN * 2) / Math.max(width, height);
  const innerWidth = Math.max(1, Math.round(width * scale));
  const innerHeight = Math.max(1, Math.round(height * scale));
  const left = Math.floor((GUIDE_SIDE - innerWidth) / 2);
  const top = Math.floor((GUIDE_SIDE - innerHeight) / 2);
  const bytes = await image
    .toColourspace("srgb")
    .resize(innerWidth, innerHeight, { fit: "fill" })
    .flatten({ background: BACKGROUND })
    .extend({
      left,
      top,
      right: GUIDE_SIDE - innerWidth - left,
      bottom: GUIDE_SIDE - innerHeight - top,
      background: BACKGROUND,
    })
    .jpeg({ quality: 94 })
    .toBuffer();
  return { bytes, mime: "image/jpeg", width: innerWidth, height: innerHeight, left, top };
}

type IronInput = Awaited<ReturnType<typeof prepareIronInput>>;

export async function extractIronGuide(guide: Uint8Array, input: IronInput) {
  const image = sharp(guide, { limitInputPixels: MAX_INPUT_PIXELS });
  const { width, height } = await image.metadata();
  if (Math.abs(width / height - 1) > 0.02) {
    throw new Error("La guía cambió el encuadre de la foto");
  }
  return image
    .resize(GUIDE_SIDE, GUIDE_SIDE, { fit: "fill" })
    .extract({ left: input.left, top: input.top, width: input.width, height: input.height })
    .png()
    .toBuffer();
}

/** Convert detector coordinates in the padded square to normalized cutout coordinates. */
export function boxesInCutout(boxes: ProtectionBox[], input: IronInput): ProtectionBox[] {
  return boxes.map(([y0, x0, y1, x1]) => [
    ((y0 * GUIDE_SIDE) / 1000 - input.top) / input.height * 1000,
    ((x0 * GUIDE_SIDE) / 1000 - input.left) / input.width * 1000,
    ((y1 * GUIDE_SIDE) / 1000 - input.top) / input.height * 1000,
    ((x1 * GUIDE_SIDE) / 1000 - input.left) / input.width * 1000,
  ]);
}

/**
 * Build a rendition from the cutout's own pixels. The guide only decides how much light each wrinkle
 * adds or removes (see lightGain), so weave, color, wear and alpha are the photo's. Pixels inside
 * detected boxes, on soft edges and beyond the cutout are never changed. `tuning` is a preset name
 * ("standard" by default, "strong" for a retry) or custom numbers (see tuning.ts). The same protections apply.
 */
export async function applyProtectedIron(cutout: Uint8Array, guide: Uint8Array, boxes: ProtectionBox[], tuning: IronStrength | IronTuning = "standard") {
  const source = sharp(cutout, { limitInputPixels: MAX_INPUT_PIXELS }).toColourspace("srgb");
  const { data: pixels, info: { width, height } } = await source.ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  if (width * height > MAX_IRON_PIXELS) throw new Error("La foto es demasiado grande para planchar");
  const aligned = await sharp(guide).toColourspace("srgb").removeAlpha().resize(width, height, { fit: "fill" }).raw().toBuffer();
  const gains = lightGain(pixels, aligned, width, height, boxes, typeof tuning === "string" ? IRON_PRESETS[tuning] : tuning);
  for (let i = 0; i < gains.length; i++) {
    const gain = gains[i];
    if (gain === 1) continue;
    const offset = i * 4;
    for (let channel = 0; channel < 3; channel++) {
      pixels[offset + channel] = Math.max(0, Math.min(255, Math.round(pixels[offset + channel] * gain)));
    }
  }
  return { pixels, width, height };
}

export async function encodeProtectedIron({ pixels, width, height }: Awaited<ReturnType<typeof applyProtectedIron>>) {
  const image = sharp(pixels, { raw: { width, height, channels: 4 } });
  return Promise.all([
    image.clone().webp({ lossless: true }).toBuffer(),
    image.resize({ width: 1600, height: 1600, fit: "inside", withoutEnlargement: true })
      .webp({ lossless: true }).toBuffer(),
    image.clone().resize({ width: 96, height: 96, fit: "inside", withoutEnlargement: true }).raw().toBuffer({ resolveWithObject: true })
      .then((thumb) => dominantColors(new Uint8ClampedArray(thumb.data), thumb.info.width)),
  ]);
}
