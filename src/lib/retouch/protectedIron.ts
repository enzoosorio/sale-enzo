import sharp from "sharp";
import { dominantColors } from "@/lib/capture/imageOps";
import type { ProtectionBox } from "./types";

const GUIDE_SIDE = 1280;
const GUIDE_MARGIN = 64;
const BACKGROUND = { r: 128, g: 128, b: 128 };
const MAX_INPUT_PIXELS = 4096 ** 2;
// Segmentation masks leave the inside of a garment at 240-254, not exactly 255.
const SOLID_ALPHA = 240;
// The guide may only lift shadows. Darkening, or skipping the core of a deep
// fold while its surroundings brighten, paints spots that look like stains.
const MAX_LIFT = 1.8;
// Beyond these the guide changed a color or a sharp mark: keep the original.
const MAX_CHROMA_CHANGE = 0.16;
const MAX_DETAIL = 70;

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

function grayBlur(data: Buffer, width: number, height: number, sigma: number) {
  return sharp(data, { raw: { width, height, channels: 1 } }).blur(sigma).greyscale().raw().toBuffer();
}

function rgbBlur(data: Buffer, width: number, height: number, sigma: number) {
  return sharp(data, { raw: { width, height, channels: 3 } }).blur(sigma).raw().toBuffer();
}

function luminance(rgb: Buffer, length: number) {
  const plane = Buffer.allocUnsafe(length);
  for (let i = 0; i < length; i++) {
    const offset = i * 3;
    plane[i] = (54 * rgb[offset] + 183 * rgb[offset + 1] + 19 * rgb[offset + 2]) >> 8;
  }
  return plane;
}

function protectionMask(pixels: Buffer, width: number, height: number, boxes: ProtectionBox[], pad: number) {
  const mask = Buffer.alloc(width * height);
  for (let i = 0; i < mask.length; i++) {
    // Protect soft edges, hairline borders and pixels beyond the cutout.
    if (pixels[i * 4 + 3] < SOLID_ALPHA || i % width === 0 || i % width === width - 1 || i < width || i >= mask.length - width) {
      mask[i] = 255;
    }
  }
  for (const [y0, x0, y1, x1] of boxes) {
    const left = Math.max(0, Math.floor(x0 / 1000 * width) - pad);
    const right = Math.min(width, Math.ceil(x1 / 1000 * width) + pad);
    const top = Math.max(0, Math.floor(y0 / 1000 * height) - pad);
    const bottom = Math.min(height, Math.ceil(y1 / 1000 * height) + pad);
    if (left >= right || top >= bottom) continue;
    for (let y = top; y < bottom; y++) mask.fill(255, y * width + left, y * width + right);
  }
  return mask;
}

/** Build a rendition using the cutout's color and alpha. The guide contributes only a smooth lightness correction. */
export async function applyProtectedIron(cutout: Uint8Array, guide: Uint8Array, boxes: ProtectionBox[]) {
  const source = sharp(cutout, { limitInputPixels: MAX_INPUT_PIXELS }).toColourspace("srgb");
  const { data: pixels, info: { width, height } } = await source.clone().ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const scale = Math.max(1, Math.max(width, height) / 1000);
  const [before, after] = await Promise.all([
    source.clone().flatten({ background: BACKGROUND }).raw().toBuffer(),
    sharp(guide).toColourspace("srgb").flatten({ background: BACKGROUND }).resize(width, height, { fit: "fill" }).raw().toBuffer(),
  ]);
  const length = width * height;
  const beforeLuma = luminance(before, length);
  const afterLuma = luminance(after, length);
  const [beforeSoft, afterSoft, beforeDetail, afterDetail, beforeColor, afterColor] = await Promise.all([
    grayBlur(beforeLuma, width, height, 3 * scale),
    grayBlur(afterLuma, width, height, 3 * scale),
    grayBlur(beforeLuma, width, height, 6 * scale),
    grayBlur(afterLuma, width, height, 6 * scale),
    rgbBlur(before, width, height, 3 * scale),
    rgbBlur(after, width, height, 3 * scale),
  ]);

  const gain = Buffer.allocUnsafe(length);
  for (let i = 0; i < length; i++) {
    gain[i] = Math.min(255, Math.round(128 * (afterSoft[i] + 6) / (beforeSoft[i] + 6)));
  }
  const exposure = await grayBlur(gain, width, height, 75 * scale);
  const protectedPixels = protectionMask(pixels, width, height, boxes, Math.ceil(14 * scale));
  for (let i = 0; i < length; i++) {
    const j = i * 3;
    const beforeSum = beforeColor[j] + beforeColor[j + 1] + beforeColor[j + 2] + 30;
    const afterSum = afterColor[j] + afterColor[j + 1] + afterColor[j + 2] + 30;
    const chromaChange = Math.abs(beforeColor[j] / beforeSum - afterColor[j] / afterSum) +
      Math.abs(beforeColor[j + 1] / beforeSum - afterColor[j + 1] / afterSum);
    const detail = Math.max(Math.abs(beforeLuma[i] - beforeDetail[i]), Math.abs(afterLuma[i] - afterDetail[i]));
    if (chromaChange > MAX_CHROMA_CHANGE || detail > MAX_DETAIL) protectedPixels[i] = 255;
  }
  const feather = await grayBlur(protectedPixels, width, height, 7 * scale);

  for (let i = 0; i < length; i++) {
    if (protectedPixels[i]) continue;
    const keep = Math.min(1, feather[i] * 5 / 255);
    const localGain = Math.max(1, Math.min(MAX_LIFT, gain[i] / Math.max(1, exposure[i])));
    const amount = 1 + (localGain - 1) * (1 - keep);
    const offset = i * 4;
    // Cap the gain for the entire pixel to preserve RGB ratios in bright fabric.
    const brightest = Math.max(pixels[offset], pixels[offset + 1], pixels[offset + 2]);
    const safeGain = Math.min(amount, 255 / Math.max(1, brightest));
    for (let channel = 0; channel < 3; channel++) {
      pixels[offset + channel] = Math.round(pixels[offset + channel] * safeGain);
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
    image.clone().resize({ width: 96, height: 96, fit: "inside", withoutEnlargement: true }).raw().toBuffer()
      .then((thumb) => dominantColors(new Uint8ClampedArray(thumb))),
  ]);
}
