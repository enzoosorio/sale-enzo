import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { applyProtectedIron, boxesInCutout, encodeProtectedIron, extractIronGuide, prepareIronInput } from "./protectedIron";

const width = 360;
const height = 180;
const protectedPoints = [[50, 90], [106, 90], [160, 90]];

async function garment() {
  const original = Buffer.alloc(width * height * 4);
  const guide = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const mark = protectedPoints.findIndex(([px, py]) => Math.abs(px - x) < 8 && Math.abs(py - y) < 5);
      const shadow = Math.round(38 * Math.exp(-((y - 90) ** 2) / 160));
      const foreground = x > 12 && x < width - 12 && y > 12 && y < height - 12;
      const color = 147 - shadow - (mark < 0 ? 0 : 12 + mark * 24);
      original.set([color, color - 12, color - 18, foreground ? (x === 13 ? 160 : 255) : 0], i * 4);
      // The guide removed all three marks and inserted a colored stripe.
      guide.set(x >= 190 && x < 201 ? [150, 65, 65] : [147, 135, 129], i * 3);
    }
  }
  return {
    cutout: await sharp(original, { raw: { width, height, channels: 4 } }).png().toBuffer(),
    guide: await sharp(guide, { raw: { width, height, channels: 3 } }).png().toBuffer(),
    original,
  };
}

describe("protected ironing", () => {
  it("softens a broad shadow while preserving detected marks, transparency and the frame", async () => {
    const { cutout, guide, original } = await garment();
    const boxes = protectedPoints.map(([x, y]): [number, number, number, number] => [
      (y - 5) / height * 1000, (x - 8) / width * 1000, (y + 5) / height * 1000, (x + 8) / width * 1000,
    ]);
    const result = await applyProtectedIron(cutout, guide, boxes);
    const pixelAt = (data: Buffer, x: number, y: number) => data.subarray((y * width + x) * 4, (y * width + x) * 4 + 4);
    for (const [x, y] of [...protectedPoints, [5, 5], [13, 90], [196, 90]]) {
      expect(pixelAt(result.pixels, x, y)).toEqual(pixelAt(original, x, y));
    }
    expect(pixelAt(result.pixels, 260, 90)[0]).toBeGreaterThan(pixelAt(original, 260, 90)[0] + 5);
    expect(result.pixels.filter((_, i) => i % 4 === 3)).toEqual(original.filter((_, i) => i % 4 === 3));

    const [full] = await encodeProtectedIron(result);
    const decoded = await sharp(full).raw().toBuffer({ resolveWithObject: true });
    expect(decoded.info).toMatchObject({ width, height, channels: 4 });
    expect(pixelAt(decoded.data, 106, 90)).toEqual(pixelAt(original, 106, 90));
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
