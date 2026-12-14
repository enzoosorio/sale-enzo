import { toHex } from "./palette";

/** Main color plus up to three secondary ones: the four circles of the Variante step. */
export const COLOR_SLOTS = 4;

/**
 * Hex of the pixel under (x, y), averaged over its opaque 3x3 neighbourhood so a
 * single noisy pixel (JPEG/WebP grain) does not decide the color. Returns null on
 * a transparent pixel: there is no fabric to pick there.
 */
export function sampleHex(data: Uint8ClampedArray, width: number, height: number, x: number, y: number): string | null {
  const cx = Math.round(x), cy = Math.round(y);
  if (cx < 0 || cy < 0 || cx >= width || cy >= height) return null;
  if (data[(cy * width + cx) * 4 + 3] < 128) return null;
  let r = 0, g = 0, b = 0, n = 0;
  for (let dy = -1; dy <= 1; dy++)
    for (let dx = -1; dx <= 1; dx++) {
      const px = cx + dx, py = cy + dy;
      if (px < 0 || py < 0 || px >= width || py >= height) continue;
      const i = (py * width + px) * 4;
      if (data[i + 3] < 250) continue; // rim pixels blend with the backdrop
      r += data[i]; g += data[i + 1]; b += data[i + 2]; n++;
    }
  if (n === 0) {
    const i = (cy * width + cx) * 4;
    return toHex(data[i], data[i + 1], data[i + 2]);
  }
  return toHex(r / n, g / n, b / n);
}

/**
 * Maps a pointer position to a pixel of an image drawn with `object-fit: contain`
 * inside `rect` (the element's box). Null when the pointer is on the letterbox.
 */
export function pointerToPixel(
  clientX: number,
  clientY: number,
  rect: { left: number; top: number; width: number; height: number },
  imageWidth: number,
  imageHeight: number,
): { x: number; y: number } | null {
  if (rect.width <= 0 || rect.height <= 0 || imageWidth <= 0 || imageHeight <= 0) return null;
  const scale = Math.min(rect.width / imageWidth, rect.height / imageHeight);
  const shownW = imageWidth * scale, shownH = imageHeight * scale;
  const x = (clientX - rect.left - (rect.width - shownW) / 2) / scale;
  const y = (clientY - rect.top - (rect.height - shownH) / 2) / scale;
  if (x < 0 || y < 0 || x >= imageWidth || y >= imageHeight) return null;
  return { x, y };
}

export interface DraftColors {
  main_color_hex: string | null;
  secondary_colors: string[];
}

/** The four slots as a list: main first, then the secondary colors. Empty slots are null. */
export function colorSlots({ main_color_hex, secondary_colors }: DraftColors): (string | null)[] {
  const all = [main_color_hex, ...secondary_colors];
  return Array.from({ length: COLOR_SLOTS }, (_, i) => all[i] ?? null);
}

/**
 * Draft patch after the owner picks `hex` for slot `index`. Slots are kept
 * contiguous (no hole between filled circles) so the main color is never empty
 * while a secondary one exists.
 */
export function withPickedColor(colors: DraftColors, index: number, hex: string): DraftColors {
  const slots = colorSlots(colors);
  slots[Math.max(0, Math.min(COLOR_SLOTS - 1, index))] = hex.toLowerCase();
  const filled = slots.filter((c): c is string => c !== null);
  return { main_color_hex: filled[0] ?? null, secondary_colors: filled.slice(1) };
}
