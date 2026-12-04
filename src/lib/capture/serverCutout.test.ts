import sharp from "sharp";
import { expect, it, vi } from "vitest";
import { encodeServerCutout, prepareCutoutInput } from "./serverCutout";

vi.mock("server-only", () => ({}));

it("normalizes a camera image and creates transparent WebP renditions with garment colors", async () => {
  const camera = await sharp({ create: { width: 2600, height: 1300, channels: 3, background: "white" } })
    .jpeg().withMetadata({ orientation: 6 }).toBuffer();
  const input = await prepareCutoutInput(camera);
  expect(await sharp(input).metadata()).toMatchObject({ format: "jpeg", width: 1024, height: 2048 });

  const garment = await sharp({ create: { width: 1700, height: 900, channels: 4, background: "#336699ff" } }).png().toBuffer();
  const png = await sharp({ create: { width: 2048, height: 1200, channels: 4, background: "#00000000" } })
    .composite([{ input: garment, gravity: "centre" }]).png().toBuffer();
  const { full, web, fields } = await encodeServerCutout(new Uint8Array(png).buffer);

  expect(await sharp(full).metadata()).toMatchObject({ format: "webp", hasAlpha: true, width: 1836, height: 1036 });
  expect(await sharp(web).metadata()).toMatchObject({ format: "webp", hasAlpha: true, width: 1600 });
  expect(fields.dominant_colors[0]).toBe("#336699");
  expect(fields.bytes_web).toBe(web.length);
  expect(fields.cutout_quality.verdict).toBe("ok");
});
