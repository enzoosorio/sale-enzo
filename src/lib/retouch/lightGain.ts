import type { ProtectionBox } from "./types";

/**
 * Light-only ironing. The model's ironed image is used to measure how much light each
 * wrinkle adds or removes, and that smooth factor multiplies the ORIGINAL pixels. Nothing from
 * the model is pasted, so the weave, the color and the wear keep being the photo's own.
 *
 * Distances are written for a 1000 px garment and grow with larger cutouts.
 */
type Plane = Float32Array;

// Insides of a segmentation mask sit at 240-254, not at exactly 255.
const SOLID_ALPHA = 240;
// Finest light the guide may correct. Narrower than this is weave, not wrinkle.
const WRINKLE_BAND = 2.5;
// Scale used to match the guide's color and overall light to the photo's.
const OVERALL_LIGHT = 60;
// How hard the guide may push. "standard" is the default. "strong" is the retry for a photo whose
// ironing did not convince: it allows more light, trusts the guide's color more and reaches closer
// to the silhouette. On strongly saturated cloth it can leave vivid creases.
export type IronStrength = "standard" | "strong";
const STRENGTHS = {
  // limit: a wrinkle may brighten or dim a pixel by at most exp(+/-limit), about x1.8 and x0.55 for
  // "standard" and x2.7 and x0.37 for "strong". chromaFade: where the guide changed the color of the
  // cloth the photo is kept; between these two chromaticity differences the correction fades out.
  standard: { limit: 0.6, chromaFade: [0.05, 0.12], edgeMargin: 14 },
  strong: { limit: 1.0, chromaFade: [0.12, 0.3], edgeMargin: 6 },
} as const;
const CHROMA_SCALE = 6;
// Margin along the silhouette, and the padded, feathered zone around detected marks.
const BOX_PAD = 22;
const BOX_FEATHER = 18;
const FREE_SMOOTHING = 4;

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
function ramp(min: number, max: number, value: number) {
  const t = clamp((value - min) / (max - min), 0, 1);
  return t * t * (3 - 2 * t);
}

/** Three box passes approximate a gaussian whose sigma is about the radius. */
function gaussian(plane: Plane, width: number, height: number, radius: number): Plane {
  const reach = Math.max(1, Math.round(radius));
  const size = 2 * reach + 1;
  const temp = new Float32Array(plane.length);
  const output = new Float32Array(plane.length);
  let source = plane;
  for (let pass = 0; pass < 3; pass++) {
    for (let y = 0; y < height; y++) {
      const row = y * width;
      let sum = source[row] * (reach + 1);
      for (let x = 1; x <= reach; x++) sum += source[row + Math.min(width - 1, x)];
      for (let x = 0; x < width; x++) {
        temp[row + x] = sum / size;
        sum += source[row + Math.min(width - 1, x + reach + 1)] - source[row + Math.max(0, x - reach)];
      }
    }
    for (let x = 0; x < width; x++) {
      let sum = temp[x] * (reach + 1);
      for (let y = 1; y <= reach; y++) sum += temp[Math.min(height - 1, y) * width + x];
      for (let y = 0; y < height; y++) {
        output[y * width + x] = sum / size;
        sum += temp[Math.min(height - 1, y + reach + 1) * width + x] - temp[Math.max(0, y - reach) * width + x];
      }
    }
    source = output;
  }
  return output;
}

/** Distance in pixels to the nearest transparent or soft pixel. */
function edgeDistance(solid: Uint8Array, width: number, height: number) {
  const distance = new Uint16Array(width * height);
  for (let i = 0; i < distance.length; i++) {
    const x = i % width;
    const y = Math.floor(i / width);
    distance[i] = !solid[i] || x === 0 || y === 0 ? 0 : Math.min(distance[i - 1], distance[i - width]) + 1;
  }
  for (let i = distance.length - 1; i >= 0; i--) {
    if (!distance[i]) continue;
    distance[i] = i % width === width - 1 || i >= distance.length - width
      ? 0
      : Math.min(distance[i], distance[i + 1] + 1, distance[i + width] + 1);
  }
  return distance;
}

const luma = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

/**
 * Per-pixel multiplier for the original RGBA cutout (1 means untouched). `guide` is the model's
 * ironed image as RGB at the cutout's size; `boxes` are detected marks, normalized to 0-1000.
 */
export function lightGain(original: Uint8Array, guide: Uint8Array, width: number, height: number, boxes: ProtectionBox[], strength: IronStrength = "standard"): Float32Array {
  const { limit, chromaFade, edgeMargin } = STRENGTHS[strength];
  const length = width * height;
  const scale = Math.max(1, Math.max(width, height) / 1000);
  const solid = new Uint8Array(length);
  const weight = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    if (original[i * 4 + 3] >= SOLID_ALPHA) {
      solid[i] = 1;
      weight[i] = 1;
    }
  }
  const distance = edgeDistance(solid, width, height);

  // Blur that ignores transparent pixels. The denominator only depends on the radius.
  const denominators = new Map<number, Plane>();
  const blur = (plane: Plane, radius: number) => {
    const reach = Math.max(1, Math.round(radius));
    let denominator = denominators.get(reach);
    if (!denominator) {
      denominator = gaussian(weight, width, height, reach);
      denominators.set(reach, denominator);
    }
    const weighted = new Float32Array(length);
    for (let i = 0; i < length; i++) weighted[i] = plane[i] * weight[i];
    const result = gaussian(weighted, width, height, reach);
    for (let i = 0; i < length; i++) result[i] = result[i] / Math.max(denominator[i], 1e-4);
    return result;
  };

  // The guide's color matched to the photo's at a very large scale, channel by channel.
  const overall = Math.round(OVERALL_LIGHT * scale);
  const matched = new Float32Array(length * 3);
  for (let channel = 0; channel < 3; channel++) {
    const photo = new Float32Array(length);
    const model = new Float32Array(length);
    for (let i = 0; i < length; i++) {
      photo[i] = original[i * 4 + channel];
      model[i] = guide[i * 3 + channel];
    }
    const photoOverall = blur(photo, overall);
    const modelOverall = blur(model, overall);
    for (let i = 0; i < length; i++) {
      matched[i * 3 + channel] = clamp(model[i] * (photoOverall[i] + 4) / (modelOverall[i] + 4), 0, 255);
    }
  }
  const photoLight = new Float32Array(length);
  const modelLight = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    photoLight[i] = Math.log(5 + luma(original[i * 4], original[i * 4 + 1], original[i * 4 + 2]));
    modelLight[i] = Math.log(5 + luma(matched[i * 3], matched[i * 3 + 1], matched[i * 3 + 2]));
  }
  const photoBroad = blur(photoLight, overall);
  const modelBroad = blur(modelLight, overall);

  // Chromaticity (color without brightness) of both images.
  const chromaticity = (get: (i: number, channel: number) => number) => {
    const red = new Float32Array(length);
    const blue = new Float32Array(length);
    for (let i = 0; i < length; i++) {
      const total = get(i, 0) + get(i, 1) + get(i, 2) + 3;
      red[i] = get(i, 0) / total;
      blue[i] = get(i, 2) / total;
    }
    return [blur(red, CHROMA_SCALE * scale), blur(blue, CHROMA_SCALE * scale)];
  };
  const [photoRed, photoBlue] = chromaticity((i, channel) => original[i * 4 + channel]);
  const [modelRed, modelBlue] = chromaticity((i, channel) => matched[i * 3 + channel]);

  // The light the guide would add or remove, between the wrinkle band and the overall light.
  const band = Math.round(WRINKLE_BAND * scale);
  const photoLow = blur(photoLight, band);
  const modelLow = blur(modelLight, band);
  const field = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    const wanted = (modelLow[i] - modelBroad[i]) - (photoLow[i] - photoBroad[i]);
    field[i] = limit * Math.tanh(wanted / limit);
  }

  // Detected marks (logos, text, stains, holes) become a smooth "keep as is" zone.
  const boxMask = new Float32Array(length);
  const pad = Math.ceil(BOX_PAD * scale);
  for (const [y0, x0, y1, x1] of boxes) {
    const left = Math.max(0, Math.floor(x0 / 1000 * width) - pad);
    const right = Math.min(width, Math.ceil(x1 / 1000 * width) + pad);
    const top = Math.max(0, Math.floor(y0 / 1000 * height) - pad);
    const bottom = Math.min(height, Math.ceil(y1 / 1000 * height) + pad);
    if (left >= right || top >= bottom) continue;
    for (let y = top; y < bottom; y++) boxMask.fill(1, y * width + left, y * width + right);
  }
  const boxKeep = gaussian(boxMask, width, height, BOX_FEATHER * scale);

  const free = new Float32Array(length);
  const margin = edgeMargin * scale;
  for (let i = 0; i < length; i++) {
    if (!solid[i]) continue;
    const colorChange = Math.abs(photoRed[i] - modelRed[i]) + Math.abs(photoBlue[i] - modelBlue[i]);
    free[i] = ramp(margin, 2.5 * margin, distance[i])
      * (1 - Math.min(1, boxKeep[i] * 2))
      * (1 - ramp(chromaFade[0], chromaFade[1], colorChange));
  }
  const freeSmooth = gaussian(free, width, height, FREE_SMOOTHING * scale);

  const gains = new Float32Array(length).fill(1);
  for (let i = 0; i < length; i++) {
    if (!solid[i]) continue;
    const brightest = Math.max(1, original[i * 4], original[i * 4 + 1], original[i * 4 + 2]);
    // Never push the brightest channel past 255: that would shift the color.
    gains[i] = Math.min(Math.exp(field[i] * Math.min(free[i], freeSmooth[i])), Math.max(1, 255 / brightest));
  }
  return gains;
}
