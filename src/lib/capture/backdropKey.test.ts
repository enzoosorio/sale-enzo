import { describe, expect, it } from "vitest";
import { applyBackdropKey, keyBackdrop, residualBackdrop } from "./backdropKey";

const CLOTH: [number, number, number] = [20, 170, 40];
const PURPLE: [number, number, number] = [110, 50, 140];

/** Builds a w x h RGBA frame; `paint(x, y)` returns the colour of each pixel. */
function frame(w: number, h: number, paint: (x: number, y: number) => [number, number, number]) {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const [r, g, b] = paint(x, y);
      data.set([r, g, b, 255], (y * w + x) * 4);
    }
  }
  return data;
}

describe("keyBackdrop", () => {
  it("keys the cloth around a garment", () => {
    const data = frame(40, 40, (x) => (x < 10 ? CLOTH : PURPLE));
    const key = keyBackdrop(data, 40, 40);
    expect(key.share).toBeCloseTo(0.25, 2);
    expect(key.colour?.[1]).toBeGreaterThan(150);
  });

  it("keys a corner of cloth that the garment encloses", () => {
    // Cloth on the left edge and a separate pocket of cloth deep inside the garment.
    const data = frame(60, 60, (x, y) => (x < 8 || (x >= 30 && x < 40 && y >= 30 && y < 40) ? CLOTH : PURPLE));
    const key = keyBackdrop(data, 60, 60);
    expect(key.mask[35 * 60 + 35]).toBe(1);
    expect(key.mask[10 * 60 + 20]).toBe(0);
  });

  it("keeps a small green logo inside the garment", () => {
    const data = frame(100, 100, (x, y) => (x < 10 ? CLOTH : x >= 50 && x < 53 && y >= 50 && y < 53 ? [30, 200, 60] : PURPLE));
    const key = keyBackdrop(data, 100, 100);
    expect(key.mask[51 * 100 + 51]).toBe(0);
  });

  it("keys nothing when the photo has no green", () => {
    const key = keyBackdrop(frame(20, 20, () => PURPLE), 20, 20);
    expect(key.share).toBe(0);
    expect(key.colour).toBeNull();
  });
});

describe("applyBackdropKey", () => {
  it("makes keyed pixels transparent and leaves the garment opaque", () => {
    const data = frame(40, 40, (x) => (x < 10 ? CLOTH : PURPLE));
    const removed = applyBackdropKey(data, 40, 40, keyBackdrop(data, 40, 40));
    expect(removed).toBeCloseTo(0.25, 2);
    expect(data[3]).toBe(0);
    expect(data[(20 * 40 + 30) * 4 + 3]).toBe(255);
    expect(residualBackdrop(data)).toBe(0);
  });

  it("removes backdrop the model kept inside the garment", () => {
    const data = frame(60, 60, (x, y) => (x < 8 || (x >= 30 && x < 40 && y >= 30 && y < 40) ? CLOTH : PURPLE));
    for (let p = 0; p < 60 * 60; p++) if (p % 60 < 8) data[p * 4 + 3] = 0; // the model got the edge cloth, not the pocket
    expect(residualBackdrop(data)).toBeGreaterThan(0.02);
    applyBackdropKey(data, 60, 60, keyBackdrop(data, 60, 60));
    expect(residualBackdrop(data)).toBe(0);
    expect(data[(35 * 60 + 35) * 4 + 3]).toBe(0);
  });

  it("does not eat a green garment shot on the green cloth", () => {
    // Garment is a different shade of green; the cloth at the edge is the reference.
    const garment: [number, number, number] = [30, 120, 110];
    const data = frame(40, 40, (x) => (x < 6 ? CLOTH : garment));
    const key = keyBackdrop(data, 40, 40);
    applyBackdropKey(data, 40, 40, key);
    expect(data[(20 * 40 + 30) * 4 + 3]).toBe(255);
  });

  it("leaves the model's mask when keying would remove most of the subject", () => {
    const data = frame(40, 40, () => CLOTH);
    for (let p = 0; p < 40 * 40; p++) if (p % 40 < 5) data[p * 4 + 3] = 0;
    const removed = applyBackdropKey(data, 40, 40, keyBackdrop(data, 40, 40));
    expect(removed).toBe(0);
    expect(data[(20 * 40 + 30) * 4 + 3]).toBe(255);
  });

  it("despills green on the rim of the garment", () => {
    const data = frame(40, 40, (x) => (x < 10 ? CLOTH : x === 10 ? [100, 115, 100] : PURPLE));
    applyBackdropKey(data, 40, 40, keyBackdrop(data, 40, 40));
    const o = (20 * 40 + 10) * 4;
    expect(data[o + 1] - Math.max(data[o], data[o + 2])).toBeLessThanOrEqual(0);
  });
});
