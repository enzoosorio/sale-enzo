import { describe, expect, it } from "vitest";
import { dominantColors, hexToRgb, labToRgb, rgbToLab } from "./palette";

type Rgba = [number, number, number, number];
const SIZE = 64;

/** A garment-shaped blob (ellipse) with a soft, backdrop-contaminated rim. */
function garment(
  fabric: (x: number, y: number) => [number, number, number],
  { rim = [0, 0, 0] as [number, number, number], shade = true } = {},
) {
  const data = new Uint8ClampedArray(SIZE * SIZE * 4);
  const c = SIZE / 2;
  for (let y = 0; y < SIZE; y++)
    for (let x = 0; x < SIZE; x++) {
      const d = Math.hypot((x - c) / 28, (y - c) / 28);
      let px: Rgba = [0, 0, 0, 0];
      if (d <= 0.9) {
        const [r, g, b] = fabric(x, y);
        // Folds: a band of the same cloth at 70% brightness.
        const k = shade && x > 40 && x < 48 ? 0.7 : 1;
        px = [r * k, g * k, b * k, 255];
      } else if (d <= 1) {
        px = [...rim, 255]; // mask rim blended with the backdrop
      }
      data.set(px, (y * SIZE + x) * 4);
    }
  return data;
}

const dist = (a: string, b: string) => {
  const [la, lb] = [hexToRgb(a)!, hexToRgb(b)!].map((v) => rgbToLab(...v));
  return Math.hypot(la[0] - lb[0], la[1] - lb[1], la[2] - lb[2]);
};

describe("dominantColors", () => {
  it("reads a white polo as white despite folds and a green-tinted rim", () => {
    const polo = garment(() => [244, 244, 242], { rim: [90, 200, 70] });
    const [main, ...rest] = dominantColors(polo, SIZE);
    expect(dist(main, "#f4f4f2")).toBeLessThan(4);
    expect(rest).toEqual([]);
  });

  it("does not turn the shadow of a white shirt into extra colors", () => {
    const polo = garment((x) => [250 - x * 0.2, 250 - x * 0.2, 250 - x * 0.2]);
    expect(dominantColors(polo, SIZE)).toHaveLength(1);
  });

  it("keeps a dark garment dark and ignores a dark transparent halo", () => {
    const hoodie = garment(() => [24, 28, 40], { rim: [0, 0, 0] });
    const colors = dominantColors(hoodie, SIZE);
    expect(colors).toHaveLength(1);
    expect(dist(colors[0], "#181c28")).toBeLessThan(4);
  });

  it("finds a real second color (logo band) and orders by share", () => {
    const tee = garment((x, y) => (y > 30 && y < 40 ? [240, 240, 240] : [200, 30, 40]));
    const colors = dominantColors(tee, SIZE);
    expect(colors).toHaveLength(2);
    expect(dist(colors[0], "#c81e28")).toBeLessThan(6);
    expect(dist(colors[1], "#f0f0f0")).toBeLessThan(6);
  });

  it("drops leftover backdrop green but keeps a genuinely green garment", () => {
    const withGreenFringe = garment((x) => (x < 14 ? [20, 190, 40] : [30, 60, 140]));
    const colors = dominantColors(withGreenFringe, SIZE);
    expect(dist(colors[0], "#1e3c8c")).toBeLessThan(6);
    expect(colors).toHaveLength(1);

    const greenShirt = garment(() => [20, 150, 60]);
    expect(dist(dominantColors(greenShirt, SIZE)[0], "#14963c")).toBeLessThan(4);
  });

  it("is deterministic and never returns more than four colors", () => {
    const stripes = garment((x) => [[220, 40, 40], [40, 160, 60], [40, 60, 200], [230, 200, 40], [140, 40, 160]][Math.floor(x / 13) % 5] as [number, number, number]);
    const first = dominantColors(stripes, SIZE);
    expect(first.length).toBeLessThanOrEqual(4);
    expect(dominantColors(stripes, SIZE)).toEqual(first);
  });

  it("returns nothing for a fully transparent image", () => {
    expect(dominantColors(new Uint8ClampedArray(SIZE * SIZE * 4), SIZE)).toEqual([]);
  });

  it("reports a warm-tinted white as a neutral, not as a pink or beige", () => {
    const polo = garment(() => [220, 209, 206]);
    const [r, g, b] = hexToRgb(dominantColors(polo, SIZE)[0])!;
    expect(Math.max(r, g, b) - Math.min(r, g, b)).toBeLessThanOrEqual(2);
  });
});

describe("dark tinted colors", () => {
  it("keeps the blue of a navy instead of calling it grey", () => {
    const navy = garment(() => [40, 46, 62]);
    const [r, , b] = hexToRgb(dominantColors(navy, SIZE)[0])!;
    expect(b - r).toBeGreaterThan(10);
  });
});

describe("labToRgb", () => {
  it("round-trips sRGB", () => {
    for (const rgb of [[200, 30, 40], [20, 150, 60], [245, 245, 240], [10, 10, 12]] as [number, number, number][]) {
      const out = labToRgb(...rgbToLab(...rgb));
      rgb.forEach((v, i) => expect(Math.abs(out[i] - v)).toBeLessThanOrEqual(1));
    }
  });
});
