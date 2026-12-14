import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { extname } from "node:path";
import { parse } from "exifr";
import sharp, { type Sharp } from "sharp";

const PIXEL_LIMIT = 48_000_000;
const takeDate = /^\d{4}:\d{2}:\d{2} \d{2}:\d{2}:\d{2}$/;
const timezone = /^(?:[+-](?:0\d|1[0-4]):[0-5]\d|Z)$/;
const requireModule = createRequire(import.meta.url);

export const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

export async function captureMetadata(bytes: Buffer) {
  const tags: Record<string, unknown> = await parse(bytes, {
    pick: ["DateTimeOriginal", "OffsetTimeOriginal", "Orientation"],
    reviveValues: false,
    translateValues: false,
  }).catch(() => undefined) ?? {};
  const date = tags.DateTimeOriginal;
  const capture = typeof date === "string" && takeDate.test(date)
    ? date.replace(/^(\d{4}):(\d{2}):(\d{2}) /, "$1-$2-$3T")
    : null;
  const offset = tags.OffsetTimeOriginal;
  const absolute = capture && typeof offset === "string" && timezone.test(offset) ? new Date(capture + offset) : null;
  return {
    capturedAt: absolute && Number.isFinite(absolute.valueOf()) ? absolute.toISOString() : null,
    capturedLocal: capture,
    orientation: typeof tags.Orientation === "number" && tags.Orientation >= 1 && tags.Orientation <= 8
      ? tags.Orientation : null,
  };
}

export async function jpegPhoto(bytes: Buffer, path: string) {
  const source = sharp(bytes, { limitInputPixels: PIXEL_LIMIT });
  const encode = (image: Sharp) => image.toColourspace("srgb").flatten({ background: "#ffffff" })
    .jpeg({ quality: 93, mozjpeg: true }).toBuffer({ resolveWithObject: true });
  try {
    return await encode(source.autoOrient());
  } catch (cause) {
    if (!/^\.hei[cf]$/i.test(extname(path))) throw cause;
    const metadata = await source.metadata();
    if (metadata.width * metadata.height > PIXEL_LIMIT) throw new Error("La foto supera el tamaño de imagen admitido.");
    const decode = requireModule("heic-decode") as (input: { buffer: Buffer }) => Promise<{
      width: number;
      height: number;
      data: Uint8ClampedArray;
    }>;
    const { width, height, data } = await decode({ buffer: bytes });
    if (width * height > PIXEL_LIMIT) throw new Error("La foto supera el tamaño de imagen admitido.");
    return encode(sharp(Buffer.from(data.buffer, data.byteOffset, data.byteLength), {
      raw: { width, height, channels: 4 },
    }));
  }
}
