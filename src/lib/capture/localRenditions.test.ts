import sharp from "sharp";
import { describe, expect, it, vi } from "vitest";
import { greenScreen } from "./greenScreen";
import { makeLocalRenditions } from "./localRenditions";

vi.mock("server-only", () => ({}));

describe("local photo renditions", () => {
  it.each(["detail", "label", "defect"] as const)("optimizes %s without changing the framing", async (role) => {
    const bytes = await sharp({
      create: { width: 1601, height: 900, channels: 3, background: "#29654a" },
    }).withMetadata({ orientation: 6 }).jpeg().toBuffer();
    const model = vi.fn();
    const result = await makeLocalRenditions(bytes, role, model);
    const web = await sharp(result.web).metadata();

    expect(model).not.toHaveBeenCalled();
    expect(result.fields).toMatchObject({
      width: 900, height: 1601, bg_provider: null, cutout_quality: null, needs_review: false, dominant_colors: [],
    });
    expect(web).toMatchObject({ width: 899, height: 1600, format: "webp" });
    expect(web.exif).toBeUndefined();
  });

  it("uses the cutout encoder and removes the background around a green logo", async () => {
    const rgba = Buffer.alloc(120 * 120 * 3);
    for (let y = 0; y < 120; y++) {
      for (let x = 0; x < 120; x++) {
        const garment = x >= 30 && x < 90 && y >= 20 && y < 100;
        const logo = x >= 51 && x < 69 && y >= 45 && y < 63;
        const pixel = (y * 120 + x) * 3;
        rgba[pixel] = garment && !logo ? 175 : 15;
        rgba[pixel + 1] = garment && !logo ? 45 : 190;
        rgba[pixel + 2] = 30;
      }
    }
    const bytes = await sharp(rgba, { raw: { width: 120, height: 120, channels: 3 } }).png().toBuffer();
    const result = await makeLocalRenditions(bytes, "front", greenScreen);
    const { data, info } = await sharp(result.full).raw().toBuffer({ resolveWithObject: true });
    expect(result.fields.bg_provider).toBe("local");
    expect(result.fields.width).toBeLessThan(120);
    expect(result.fields.dominant_colors.length).toBeGreaterThan(0);
    expect(data[3]).toBe(0);
    const logoPixel = ((Math.floor(info.height / 2) - 4) * info.width + Math.floor(info.width / 2)) * 4;
    expect(data[logoPixel + 3]).toBe(255);
    expect(data[logoPixel + 1]).toBeGreaterThan(data[logoPixel]);
  });
});
