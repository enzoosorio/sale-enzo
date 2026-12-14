/**
 * Colour keying of the green capture backdrop for close-ups. BiRefNet decides
 * what is "subject" by shape, so it keeps backdrop that is enclosed by the
 * garment (a corner of the cloth behind a label). The backdrop colour is a
 * known, saturated green, so it can be removed by colour instead.
 *
 * Pure functions over RGBA buffers: no sharp, no I/O.
 */

/** Green excess (g - max(r, b)) from which a pixel counts as backdrop candidate. */
export const KEY_MIN_EXCESS = 20;
/** Excess at which a keyed pixel is fully transparent; between MIN and this it feathers. */
export const KEY_FULL_EXCESS = 60;
/** A green region must cover this share of the frame, or touch the frame edge, to be backdrop. */
export const KEY_MIN_REGION = 0.004;
/** Green regions further than this (RGB distance) from the border cloth colour are the garment's own. */
export const KEY_COLOUR_TOLERANCE = 70;

/** If keying would remove more than this share of the model's subject, the garment itself is green: don't key. */
export const MAX_KEYED_SUBJECT = 0.6;

const excess = (data: Uint8ClampedArray | Uint8Array, p: number, stride: number) =>
  data[p * stride + 1] - Math.max(data[p * stride], data[p * stride + 2]);

export interface BackdropKey {
  /** 1 where the pixel is backdrop (removed), 0 elsewhere. */
  mask: Uint8Array;
  /** Share of the frame removed, 0-1. */
  share: number;
  /** Mean colour of the backdrop found, or null when there is none. */
  colour: [number, number, number] | null;
}

/**
 * Finds backdrop regions by colour. A connected green region is backdrop when
 * it touches the frame edge (the cloth around the garment) or is large and has
 * the colour of that cloth (a corner enclosed by the garment). Small interior
 * green (a logo) and green of another shade (a green garment) are left alone.
 */
export function keyBackdrop(data: Uint8ClampedArray | Uint8Array, width: number, height: number, stride = 4): BackdropKey {
  const total = width * height;
  const candidate = new Uint8Array(total);
  for (let p = 0; p < total; p++) if (excess(data, p, stride) >= KEY_MIN_EXCESS) candidate[p] = 1;

  const region = new Int32Array(total).fill(-1);
  const stack = new Int32Array(total);
  const regions: { size: number; touchesEdge: boolean; r: number; g: number; b: number }[] = [];
  for (let start = 0; start < total; start++) {
    if (!candidate[start] || region[start] >= 0) continue;
    const id = regions.length;
    const info = { size: 0, touchesEdge: false, r: 0, g: 0, b: 0 };
    let top = 0;
    stack[top++] = start;
    region[start] = id;
    while (top > 0) {
      const p = stack[--top];
      info.size++;
      info.r += data[p * stride]; info.g += data[p * stride + 1]; info.b += data[p * stride + 2];
      const x = p % width;
      const y = (p - x) / width;
      if (x === 0 || y === 0 || x === width - 1 || y === height - 1) info.touchesEdge = true;
      const visit = (q: number) => { if (candidate[q] && region[q] < 0) { region[q] = id; stack[top++] = q; } };
      if (x > 0) visit(p - 1);
      if (x < width - 1) visit(p + 1);
      if (y > 0) visit(p - width);
      if (y < height - 1) visit(p + width);
    }
    regions.push(info);
  }

  // Reference cloth colour: the average of the green that touches the frame edge.
  let ref: [number, number, number] | null = null;
  let refSize = 0;
  const edge = regions.filter((r) => r.touchesEdge && r.size >= total * 0.0005);
  if (edge.length > 0) {
    const sum = edge.reduce((a, r) => [a[0] + r.r, a[1] + r.g, a[2] + r.b, a[3] + r.size], [0, 0, 0, 0]);
    refSize = sum[3];
    ref = [sum[0] / refSize, sum[1] / refSize, sum[2] / refSize];
  }

  const mask = new Uint8Array(total);
  const kept = new Uint8Array(regions.length);
  let removed = 0;
  let sr = 0, sg = 0, sb = 0;
  for (const [id, r] of regions.entries()) {
    const mean: [number, number, number] = [r.r / r.size, r.g / r.size, r.b / r.size];
    const near = ref ? Math.hypot(mean[0] - ref[0], mean[1] - ref[1], mean[2] - ref[2]) <= KEY_COLOUR_TOLERANCE : false;
    const keep = r.touchesEdge ? near || !ref : near && r.size >= total * KEY_MIN_REGION;
    if (!keep) continue;
    kept[id] = 1;
    removed += r.size;
    sr += r.r; sg += r.g; sb += r.b;
  }
  for (let p = 0; p < total; p++) if (region[p] >= 0 && kept[region[p]]) mask[p] = 1;
  return {
    mask,
    share: removed / total,
    colour: removed > 0 ? [sr / removed, sg / removed, sb / removed] : null,
  };
}

/**
 * Removes the keyed backdrop from an RGBA cutout in place: alpha goes to 0
 * on keyed pixels, feathers on their one-pixel rim, and green spill on pixels
 * next to the backdrop is pulled back to the neighbouring red/blue level.
 * Returns the share of formerly opaque pixels that were removed.
 */
export function applyBackdropKey(rgba: Uint8ClampedArray, width: number, height: number, key: BackdropKey): number {
  const total = width * height;
  let opaque = 0;
  let removed = 0;
  for (let p = 0; p < total; p++) {
    if (rgba[p * 4 + 3] <= 128) continue;
    opaque++;
    if (key.mask[p]) removed++;
  }
  // Keying away most of what the model called subject means the garment itself is green: leave the model's mask.
  if (opaque === 0 || removed / opaque > MAX_KEYED_SUBJECT) return 0;
  opaque = 0;
  removed = 0;
  const near = new Uint8Array(total); // pixel is within 2px of backdrop
  for (let p = 0; p < total; p++) {
    if (!key.mask[p]) continue;
    const x = p % width;
    const y = (p - x) / width;
    for (let dy = -2; dy <= 2; dy++) {
      for (let dx = -2; dx <= 2; dx++) {
        const nx = x + dx, ny = y + dy;
        if (nx >= 0 && ny >= 0 && nx < width && ny < height) near[ny * width + nx] = 1;
      }
    }
  }
  for (let p = 0; p < total; p++) {
    const o = p * 4;
    if (rgba[o + 3] > 128) opaque++;
    if (key.mask[p]) {
      if (rgba[o + 3] > 128) removed++;
      rgba[o + 3] = 0;
      continue;
    }
    if (!near[p]) continue;
    const g = rgba[o + 1] - Math.max(rgba[o], rgba[o + 2]);
    if (g <= 0) continue;
    // Spill: halo pixels between garment and cloth. Strong spill fades out, the rest is despilled.
    if (g >= 14) rgba[o + 3] = Math.min(rgba[o + 3], Math.round(255 * Math.min(1, Math.max(0, (KEY_MIN_EXCESS + 17 - g) / 31))));
    rgba[o + 1] -= g;
  }
  return opaque === 0 ? 0 : removed / opaque;
}

/** Share of opaque (alpha > 128) pixels that are still backdrop green. Measures what a viewer would still see. */
export function residualBackdrop(rgba: Uint8ClampedArray | Uint8Array, minExcess = 35): number {
  let opaque = 0;
  let green = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    if (rgba[i + 3] <= 128) continue;
    opaque++;
    if (rgba[i + 1] - Math.max(rgba[i], rgba[i + 2]) >= minExcess) green++;
  }
  return opaque === 0 ? 0 : green / opaque;
}
