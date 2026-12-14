/**
 * Garment palette from an RGBA thumbnail of the cutout. Pure functions so they
 * can be unit-tested without a canvas.
 *
 * Why not plain k-means over every opaque pixel: the pixels that lie about the
 * fabric are (1) the rim of the mask, mixed with the green backdrop or with
 * transparent black, (2) the folds and shadows, which are darker versions of
 * the same cloth and used to come out as "different" grey/violet colors.
 * So: inset from the edge, drop leftover backdrop green, cluster in Lab where
 * lightness counts less than hue, merge clusters that are only shade apart, and
 * report each color from its lit pixels rather than its average.
 */

export const toHex = (r: number, g: number, b: number): string =>
  "#" + [r, g, b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0")).join("");

export function hexToRgb(hex: string): [number, number, number] | null {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

const linear = (v: number) => {
  const c = v / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
const labF = (t: number) => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116);

/** sRGB (0-255) to CIE Lab (D65). */
export function rgbToLab(r: number, g: number, b: number): [number, number, number] {
  const lr = linear(r), lg = linear(g), lb = linear(b);
  const fx = labF((0.4124564 * lr + 0.3575761 * lg + 0.1804375 * lb) / 0.95047);
  const fy = labF(0.2126729 * lr + 0.7151522 * lg + 0.072175 * lb);
  const fz = labF((0.0193339 * lr + 0.119192 * lg + 0.9503041 * lb) / 1.08883);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

/** CIE Lab (D65) back to sRGB (0-255, clamped). */
export function labToRgb(L: number, a: number, b: number): [number, number, number] {
  const fy = (L + 16) / 116, fx = fy + a / 500, fz = fy - b / 200;
  const inv = (t: number) => (t ** 3 > 216 / 24389 ? t ** 3 : (116 * t - 16) / (24389 / 27));
  const x = inv(fx) * 0.95047, y = L > 8 ? fy ** 3 : L / (24389 / 27), z = inv(fz) * 1.08883;
  const lin = [3.2404542 * x - 1.5371385 * y - 0.4985314 * z, -0.969266 * x + 1.8760108 * y + 0.041556 * z, 0.0556434 * x - 0.2040259 * y + 1.0572252 * z];
  const enc = (c: number) => Math.max(0, Math.min(255, Math.round(255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * Math.max(c, 0) ** (1 / 2.4) - 0.055))));
  return [enc(lin[0]), enc(lin[1]), enc(lin[2])];
}

/** Below this Lab chroma a color is a neutral (white/grey/black) whose tint is just the photo's white balance. */
const NEUTRAL_CHROMA = 8;
/** Dark colors are naturally low in chroma (a navy or charcoal): only light ones are read as white-balance cast. */
const NEUTRAL_MIN_LIGHTNESS = 65;

/** Lightness counts less than hue: a shadow is the same cloth, a different hue is not. */
const L_WEIGHT = 0.4;
const labDistance = (a: ArrayLike<number>, b: ArrayLike<number>) =>
  Math.hypot((a[0] - b[0]) * L_WEIGHT, a[1] - b[1], a[2] - b[2]);

export interface PaletteOptions {
  /** Colors returned at most. */
  maxColors?: number;
  /** Clusters closer than this (weighted Lab) are one color in different light. */
  mergeDistance?: number;
  /** Clusters under this share of the garment are dropped (the biggest always stays). */
  minShare?: number;
  /** Pixels this close to the mask rim are ignored (they blend with the backdrop). */
  edgeInset?: number;
}

const SOLID = 250;
const MAX_SAMPLES = 3000;
const SEED_CLUSTERS = 6;
const ITERATIONS = 10;

/** Backdrop green that survived the mask: saturated, clearly above red and blue. */
const isBackdropGreen = (r: number, g: number, b: number) => g > 90 && g > r * 1.25 && g > b * 1.25;

/** Opaque pixels at least `inset` pixels away from any non-solid pixel. */
function interiorPixels(data: Uint8ClampedArray, width: number, inset: number): number[] {
  const height = data.length / 4 / width;
  const solid = (x: number, y: number) => data[(y * width + x) * 4 + 3] >= SOLID;
  const kept: number[] = [];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!solid(x, y)) continue;
      let inside = x >= inset && y >= inset && x < width - inset && y < height - inset;
      for (let dy = -inset; inside && dy <= inset; dy++)
        for (let dx = -inset; inside && dx <= inset; dx++) if (!solid(x + dx, y + dy)) inside = false;
      if (inside) kept.push(y * width + x);
    }
  }
  return kept;
}

/** Pixel indices that can speak for the fabric, from strictest to loosest rule. */
function fabricPixels(data: Uint8ClampedArray, width: number, inset: number): number[] {
  let pixels = interiorPixels(data, width, inset);
  if (pixels.length < 40) pixels = interiorPixels(data, width, 0);
  if (pixels.length === 0) {
    for (let p = 0; p < data.length / 4; p++) if (data[p * 4 + 3] > 200) pixels.push(p);
  }
  // Leftover backdrop only counts as fabric when the garment really is green.
  const green = pixels.filter((p) => isBackdropGreen(data[p * 4], data[p * 4 + 1], data[p * 4 + 2]));
  if (green.length > 0 && green.length / pixels.length < 0.35) {
    const drop = new Set(green);
    return pixels.filter((p) => !drop.has(p));
  }
  return pixels;
}

interface Cluster {
  members: number[];
  centroid: [number, number, number];
}

/**
 * Up to `maxColors` hex colors ordered by share of the garment. Deterministic.
 * `data` is RGBA, `width` its row length.
 */
export function dominantColors(data: Uint8ClampedArray, width: number, options: PaletteOptions = {}): string[] {
  const { maxColors = 4, mergeDistance = 20, minShare = 0.06, edgeInset = 2 } = options;
  const all = fabricPixels(data, width, edgeInset);
  if (all.length === 0) return [];

  const step = Math.max(1, Math.ceil(all.length / MAX_SAMPLES));
  const samples = all.filter((_, i) => i % step === 0);
  const rgb = samples.map((p) => [data[p * 4], data[p * 4 + 1], data[p * 4 + 2]] as const);
  const lab = rgb.map(([r, g, b]) => rgbToLab(r, g, b));

  // Farthest-point seeding, starting from the pixel closest to the mean: no randomness.
  const mean = [0, 1, 2].map((c) => lab.reduce((s, v) => s + v[c], 0) / lab.length);
  const nearest = (to: ArrayLike<number>, among: number[][]) =>
    among.reduce((best, v, i) => (labDistance(v, to) < labDistance(among[best], to) ? i : best), 0);
  const seeds: number[][] = [lab[nearest(mean, lab)]];
  while (seeds.length < Math.min(SEED_CLUSTERS, lab.length)) {
    let far = 0, farDist = -1;
    lab.forEach((v, i) => {
      const d = Math.min(...seeds.map((s) => labDistance(v, s)));
      if (d > farDist) { farDist = d; far = i; }
    });
    if (farDist < 1) break;
    seeds.push(lab[far]);
  }

  let centroids = seeds.map((s) => [...s]);
  const assign = new Int32Array(lab.length);
  for (let it = 0; it < ITERATIONS; it++) {
    const sums = centroids.map(() => [0, 0, 0, 0]);
    lab.forEach((v, i) => {
      let best = 0, bestDist = Infinity;
      centroids.forEach((c, k) => {
        const d = labDistance(v, c);
        if (d < bestDist) { bestDist = d; best = k; }
      });
      assign[i] = best;
      sums[best][0] += v[0]; sums[best][1] += v[1]; sums[best][2] += v[2]; sums[best][3]++;
    });
    centroids = sums.map((s, k) => (s[3] ? [s[0] / s[3], s[1] / s[3], s[2] / s[3]] : centroids[k]));
  }

  let clusters: Cluster[] = centroids
    .map((c, k) => ({
      members: lab.flatMap((_, i) => (assign[i] === k ? [i] : [])),
      centroid: c as [number, number, number],
    }))
    .filter((c) => c.members.length > 0);

  // Shade, not color: fold clusters that sit within `mergeDistance` of each other.
  for (;;) {
    let pair: [number, number] | null = null;
    let closest = mergeDistance;
    for (let i = 0; i < clusters.length; i++)
      for (let j = i + 1; j < clusters.length; j++) {
        const d = labDistance(clusters[i].centroid, clusters[j].centroid);
        if (d < closest) { closest = d; pair = [i, j]; }
      }
    if (!pair) break;
    const [a, b] = [clusters[pair[0]], clusters[pair[1]]];
    const total = a.members.length + b.members.length;
    const centroid = [0, 1, 2].map(
      (c) => (a.centroid[c] * a.members.length + b.centroid[c] * b.members.length) / total,
    ) as [number, number, number];
    clusters = clusters.filter((_, i) => i !== pair![0] && i !== pair![1]).concat({ members: a.members.concat(b.members), centroid });
  }

  clusters.sort((a, b) => b.members.length - a.members.length);
  const kept = clusters.filter((c, i) => i === 0 || c.members.length / lab.length >= minShare).slice(0, maxColors);

  const colors = kept.map((cluster) => {
    // The lit fabric, not the folds: drop the darkest fifth and take the median of the rest.
    const byLight = [...cluster.members].sort((a, b) => lab[a][0] - lab[b][0]);
    const lit = byLight.slice(Math.floor(byLight.length * 0.2));
    const median = (c: number) => {
      const values = lit.map((i) => rgb[i][c]).sort((a, b) => a - b);
      return values[Math.floor(values.length / 2)];
    };
    const [r, g, b] = [median(0), median(1), median(2)];
    const [L, la, lb] = rgbToLab(r, g, b);
    if (L > NEUTRAL_MIN_LIGHTNESS && Math.hypot(la, lb) < NEUTRAL_CHROMA) return toHex(...labToRgb(L, 0, 0));
    return toHex(r, g, b);
  });
  return colors.filter((hex, i) => colors.indexOf(hex) === i);
}
