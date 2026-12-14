import { describe, expect, it } from "vitest";
import { colorSlots, pointerToPixel, sampleHex, withPickedColor } from "./colorPick";

describe("sampleHex", () => {
  const W = 4;
  const image = (paint: (x: number, y: number) => number[]) => {
    const data = new Uint8ClampedArray(W * W * 4);
    for (let y = 0; y < W; y++) for (let x = 0; x < W; x++) data.set(paint(x, y), (y * W + x) * 4);
    return data;
  };

  it("averages the opaque neighbourhood", () => {
    const data = image((x) => (x % 2 ? [110, 110, 110, 255] : [90, 90, 90, 255]));
    expect(sampleHex(data, W, W, 1, 1)).toBe("#616161");
  });

  it("ignores half-transparent rim pixels around the pick", () => {
    const data = image((x) => (x === 0 ? [0, 255, 0, 120] : [200, 0, 0, 255]));
    expect(sampleHex(data, W, W, 1, 1)).toBe("#c80000");
  });

  it("refuses transparent pixels and positions outside the image", () => {
    const data = image(() => [10, 10, 10, 0]);
    expect(sampleHex(data, W, W, 1, 1)).toBeNull();
    expect(sampleHex(data, W, W, 9, 1)).toBeNull();
  });
});

describe("pointerToPixel", () => {
  const rect = { left: 100, top: 50, width: 200, height: 100 };

  it("accounts for the letterbox of an object-fit: contain image", () => {
    // 100x100 image in a 200x100 box: shown 100 wide, centred (letterbox 50px each side).
    expect(pointerToPixel(200, 100, rect, 100, 100)).toEqual({ x: 50, y: 50 });
    expect(pointerToPixel(120, 100, rect, 100, 100)).toBeNull();
  });

  it("scales to image pixels", () => {
    expect(pointerToPixel(100, 50, rect, 400, 200)).toEqual({ x: 0, y: 0 });
    expect(pointerToPixel(299, 149, rect, 400, 200)?.x).toBeCloseTo(398);
  });
});

describe("color slots", () => {
  it("lists four slots, main first", () => {
    expect(colorSlots({ main_color_hex: "#111111", secondary_colors: ["#222222"] })).toEqual(["#111111", "#222222", null, null]);
    expect(colorSlots({ main_color_hex: null, secondary_colors: [] })).toEqual([null, null, null, null]);
  });

  it("replaces one slot and keeps the others", () => {
    const next = withPickedColor({ main_color_hex: "#111111", secondary_colors: ["#222222", "#333333"] }, 1, "#ABCDEF");
    expect(next).toEqual({ main_color_hex: "#111111", secondary_colors: ["#abcdef", "#333333"] });
  });

  it("fills an empty slot without leaving holes", () => {
    const next = withPickedColor({ main_color_hex: "#111111", secondary_colors: [] }, 3, "#ffffff");
    expect(next).toEqual({ main_color_hex: "#111111", secondary_colors: ["#ffffff"] });
  });

  it("picking the main slot of an empty draft sets the main color", () => {
    expect(withPickedColor({ main_color_hex: null, secondary_colors: [] }, 0, "#00ff00").main_color_hex).toBe("#00ff00");
  });
});
