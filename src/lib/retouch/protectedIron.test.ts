import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { applyProtectedIron, boxesInCutout, encodeProtectedIron, extractIronGuide, prepareIronInput } from "./protectedIron";

const width = 360;
const height = 180;
const protectedPoints = [[50, 90], [106, 90], [160, 90]];

async function garment(interiorAlpha = 255) {
  const original = Buffer.alloc(width * height * 4);
  const guide = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const mark = protectedPoints.findIndex(([px, py]) => Math.abs(px - x) < 8 && Math.abs(py - y) < 5);
      const shadow = Math.round(38 * Math.exp(-((y - 90) ** 2) / 160));
      const foreground = x > 12 && x < width - 12 && y > 12 && y < height - 12;
      const color = 147 - shadow - (mark < 0 ? 0 : 12 + mark * 24);
      original.set([color, color - 12, color - 18, foreground ? (x === 13 ? 160 : interiorAlpha) : 0], i * 4);
      // The guide removed all three marks and painted a wide stripe of another color.
      guide.set(x >= 190 && x < 220 ? [150, 65, 65] : [147, 135, 129], i * 3);
    }
  }
  return {
    cutout: await sharp(original, { raw: { width, height, channels: 4 } }).png().toBuffer(),
    guide: await sharp(guide, { raw: { width, height, channels: 3 } }).png().toBuffer(),
    original,
  };
}

const png = (data: Buffer, channels: 3 | 4) => sharp(data, { raw: { width, height, channels } }).png().toBuffer();

/** Deterministic grain in [-1, 1]: the same (x, y) and seed always give the same value. */
const grain = (x: number, y: number, seed: number) => {
  const n = Math.sin(x * 12.9898 + y * 78.233 + seed * 37.719) * 43758.5453;
  return (n - Math.floor(n)) * 2 - 1;
};

describe("protected ironing", () => {
  // BiRefNet leaves the inside of a garment just under fully opaque.
  it.each([255, 252])("softens a broad shadow while preserving detected marks, transparency and the frame (alpha %i)", async (alpha) => {
    const { cutout, guide, original } = await garment(alpha);
    const boxes = protectedPoints.map(([x, y]): [number, number, number, number] => [
      (y - 5) / height * 1000, (x - 8) / width * 1000, (y + 5) / height * 1000, (x + 8) / width * 1000,
    ]);
    const result = await applyProtectedIron(cutout, guide, boxes);
    const pixelAt = (data: Buffer, x: number, y: number) => data.subarray((y * width + x) * 4, (y * width + x) * 4 + 4);
    // Marks, the transparent frame, a soft edge and a color the guide invented stay byte for byte.
    for (const [x, y] of [...protectedPoints, [5, 5], [13, 90], [205, 90]]) {
      expect(pixelAt(result.pixels, x, y)).toEqual(pixelAt(original, x, y));
    }
    expect(pixelAt(result.pixels, 260, 90)[0]).toBeGreaterThan(pixelAt(original, 260, 90)[0] + 5);
    expect(result.pixels.filter((_, i) => i % 4 === 3)).toEqual(original.filter((_, i) => i % 4 === 3));

    const [full] = await encodeProtectedIron(result);
    const decoded = await sharp(full).raw().toBuffer({ resolveWithObject: true });
    expect(decoded.info).toMatchObject({ width, height, channels: 4 });
    expect(pixelAt(decoded.data, 106, 90)).toEqual(pixelAt(original, 106, 90));
  });

  it("keeps the weave of the photo and changes only its light", async () => {
    const original = Buffer.alloc(width * height * 4);
    const guide = Buffer.alloc(width * height * 3);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const fold = 60 * Math.exp(-((x - 180) ** 2) / 200);
        // Threads about 3 px wide, so the weave is a little coarser than the model's finest correction.
        const weave = 14 * grain(Math.floor(x / 3), Math.floor(y / 3), 1);
        const base = 150 - fold + weave;
        original.set([base, base * 0.9, base * 0.8, 255], (y * width + x) * 4);
        // The model ironed the fold away and drew its own, different grain.
        const own = 150 + 14 * grain(Math.floor(x / 3), Math.floor(y / 3), 2);
        guide.set([own, own * 0.9, own * 0.8], (y * width + x) * 3);
      }
    }
    const { pixels } = await applyProtectedIron(await png(original, 4), await png(guide, 3), []);
    const at = (data: Buffer, x: number, y: number, c = 0) => data[(y * width + x) * 4 + c];

    // The fold is lifted.
    expect(at(pixels, 180, 90)).toBeGreaterThan(at(original, 180, 90) + 15);

    // The grain is the photo's: its fine detail correlates with the original and has the same strength.
    const fine = (data: Buffer, x: number, y: number) => {
      let sum = 0;
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) sum += at(data, x + dx, y + dy);
      return at(data, x, y) - sum / 25;
    };
    let sxy = 0, sxx = 0, syy = 0;
    for (let y = 40; y < 140; y++) for (let x = 60; x < 300; x++) {
      const a = fine(original, x, y), b = fine(pixels, x, y);
      sxy += a * b; sxx += a * a; syy += b * b;
    }
    expect(sxy / Math.sqrt(sxx * syy)).toBeGreaterThan(0.98);
    expect(Math.sqrt(syy / sxx)).toBeGreaterThan(0.97);

    // Only light changed: red, green and blue are multiplied by the same factor.
    let compared = 0;
    for (let i = 0; i < width * height; i++) {
      const o = i * 4;
      if (original[o] < 80 || original[o + 2] < 80) continue;
      const ratios = [0, 1, 2].map((c) => pixels[o + c] / original[o + c]);
      expect(Math.max(...ratios) - Math.min(...ratios)).toBeLessThan(0.025);
      compared++;
    }
    expect(compared).toBeGreaterThan(width * height / 2);
  });

  it("limits how much light one pixel can gain or lose, whatever the guide shows", async () => {
    const original = Buffer.alloc(width * height * 4);
    const guide = Buffer.alloc(width * height * 3);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        original.set([100, 100, 100, 255], (y * width + x) * 4);
        const bright = Math.abs(x - 120) < 25 && Math.abs(y - 90) < 25;
        const dark = Math.abs(x - 240) < 25 && Math.abs(y - 90) < 25;
        const value = bright ? 255 : dark ? 10 : 100;
        guide.set([value, value, value], (y * width + x) * 3);
      }
    }
    const { pixels } = await applyProtectedIron(await png(original, 4), await png(guide, 3), []);
    expect(pixels[(90 * width + 120) * 4]).toBeGreaterThan(100);
    expect(pixels[(90 * width + 240) * 4]).toBeLessThan(100);
    for (let i = 0; i < width * height; i++) {
      expect(pixels[i * 4]).toBeLessThanOrEqual(Math.round(100 * Math.exp(0.6)));
      expect(pixels[i * 4]).toBeGreaterThanOrEqual(Math.round(100 * Math.exp(-0.6)));
    }
  });

  describe("strong retry", () => {
    const extremes = async () => {
      const original = Buffer.alloc(width * height * 4);
      const guide = Buffer.alloc(width * height * 3);
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          original.set([100, 100, 100, 255], (y * width + x) * 4);
          const bright = Math.abs(x - 120) < 25 && Math.abs(y - 90) < 25;
          const dark = Math.abs(x - 240) < 25 && Math.abs(y - 90) < 25;
          const value = bright ? 255 : dark ? 10 : 100;
          guide.set([value, value, value], (y * width + x) * 3);
        }
      }
      return { cutout: await png(original, 4), guide: await png(guide, 3) };
    };

    it("dares more light than the standard ironing, within its own limit", async () => {
      const { cutout, guide } = await extremes();
      const standard = await applyProtectedIron(cutout, guide, []);
      const strong = await applyProtectedIron(cutout, guide, [], "strong");
      const bright = (data: Buffer) => data[(90 * width + 120) * 4];
      const dark = (data: Buffer) => data[(90 * width + 240) * 4];
      expect(bright(strong.pixels)).toBeGreaterThan(bright(standard.pixels));
      expect(dark(strong.pixels)).toBeLessThan(dark(standard.pixels));
      for (let i = 0; i < width * height; i++) {
        expect(strong.pixels[i * 4]).toBeLessThanOrEqual(255);
        expect(strong.pixels[i * 4]).toBeGreaterThanOrEqual(Math.round(100 * Math.exp(-1)));
      }
    });

    it("still preserves detected marks, transparency, the frame and soft edges", async () => {
      const { cutout, guide, original } = await garment(252);
      const boxes = protectedPoints.map(([x, y]): [number, number, number, number] => [
        (y - 5) / height * 1000, (x - 8) / width * 1000, (y + 5) / height * 1000, (x + 8) / width * 1000,
      ]);
      const { pixels } = await applyProtectedIron(cutout, guide, boxes, "strong");
      const pixelAt = (data: Buffer, x: number, y: number) => data.subarray((y * width + x) * 4, (y * width + x) * 4 + 4);
      for (const [x, y] of [...protectedPoints, [5, 5], [13, 90]]) {
        expect(pixelAt(pixels, x, y)).toEqual(pixelAt(original, x, y));
      }
      expect(pixels.filter((_, i) => i % 4 === 3)).toEqual(original.filter((_, i) => i % 4 === 3));
    });
  });

  describe("custom tuning and zones to keep", () => {
    const extremes = async () => {
      const original = Buffer.alloc(width * height * 4);
      const guide = Buffer.alloc(width * height * 3);
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          original.set([100, 100, 100, 255], (y * width + x) * 4);
          const bright = Math.abs(x - 120) < 25 && Math.abs(y - 90) < 25;
          const value = bright ? 200 : 100;
          guide.set([value, value, value], (y * width + x) * 3);
        }
      }
      return { cutout: await png(original, 4), guide: await png(guide, 3), original };
    };
    const at = (data: Buffer, x: number, y: number) => data[(y * width + x) * 4];

    it("runs custom numbers exactly like the preset they equal", async () => {
      const { cutout, guide } = await extremes();
      const preset = await applyProtectedIron(cutout, guide, [], "strong");
      const same = await applyProtectedIron(cutout, guide, [], { limit: 1.0, chromaFade: [0.12, 0.3], edgeMargin: 6 });
      expect(same.pixels.equals(preset.pixels)).toBe(true);
    });

    it("lets custom numbers change how much light is added", async () => {
      const { cutout, guide, original } = await extremes();
      const gentle = await applyProtectedIron(cutout, guide, [], { limit: 0.25, chromaFade: [0.05, 0.12], edgeMargin: 14 });
      const bold = await applyProtectedIron(cutout, guide, [], { limit: 1.0, chromaFade: [0.05, 0.12], edgeMargin: 14 });
      expect(at(gentle.pixels, 120, 90)).toBeGreaterThan(at(original, 120, 90));
      expect(at(bold.pixels, 120, 90)).toBeGreaterThan(at(gentle.pixels, 120, 90) + 20);
      // The gentle limit exp(0.25) is about x1.28.
      expect(at(gentle.pixels, 120, 90)).toBeLessThanOrEqual(Math.round(100 * Math.exp(0.25)));
    });

    it("keeps a zone drawn by hand byte for byte, with the soft ramp around it", async () => {
      const { cutout, guide, original } = await extremes();
      const free = await applyProtectedIron(cutout, guide, [], "strong");
      expect(at(free.pixels, 120, 90)).toBeGreaterThan(at(original, 120, 90) + 20);
      // A hole the detector missed: the person marks it.
      const zone: [number, number, number, number] = [(90 - 20) / height * 1000, (120 - 20) / width * 1000, (90 + 20) / height * 1000, (120 + 20) / width * 1000];
      const kept = await applyProtectedIron(cutout, guide, [zone], "strong");
      expect(at(kept.pixels, 120, 90)).toBe(at(original, 120, 90));
      expect(at(kept.pixels, 135, 90)).toBe(at(original, 135, 90));
    });
  });

  it("maps the padded model framing back to the same cutout and rejects a mismatched guide", async () => {
    const { cutout, guide } = await garment();
    const input = await prepareIronInput(cutout);
    expect(await sharp(input.bytes).metadata()).toMatchObject({ width: 1280, height: 1280 });
    expect(boxesInCutout([[500, 500, 600, 600]], input)[0].slice(0, 2)).toEqual([500, 500]);
    expect(await sharp(await extractIronGuide(input.bytes, input)).metadata()).toMatchObject({
      width: input.width, height: input.height,
    });
    await expect(extractIronGuide(guide, input)).rejects.toThrow("encuadre");
  });
});
