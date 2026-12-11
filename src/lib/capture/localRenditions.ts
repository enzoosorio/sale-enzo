import sharp from "sharp";
import type { ShotRole } from "@/lib/catalog/schema";
import { backdropShare } from "./imageOps";
import { photoTreatment } from "./photoState";

/** A close-up is cut out when green backdrop covers at least this share of the frame. */
export const CLOSEUP_BACKDROP_MIN = 0.12;
import { encodeServerCutout, prepareCutoutInput } from "./serverCutout";

export type CutoutEngine = (jpeg: Buffer) => Promise<ArrayBuffer>;

/** Produces media bytes and row fields without touching storage or the queue. */
export async function makeLocalRenditions(bytes: Uint8Array, role: ShotRole | null, cutout: CutoutEngine) {
  if (photoTreatment(role) === "cutout") {
    const input = await prepareCutoutInput(bytes);
    const result = await encodeServerCutout(await cutout(input));
    return { ...result, fields: { ...result.fields, bg_provider: "local" as const } };
  }

  // Close-ups: cut out only when the backdrop is a real part of the frame, keeping the framing.
  const thumb = await sharp(bytes).autoOrient().resize(256, 256, { fit: "inside" }).ensureAlpha().raw().toBuffer();
  if (backdropShare(new Uint8ClampedArray(thumb)) >= CLOSEUP_BACKDROP_MIN) {
    const input = await prepareCutoutInput(bytes);
    const result = await encodeServerCutout(await cutout(input), { keepFrame: true, source: input });
    const lost = result.fields.cutout_quality.verdict === "failed";
    // A failed mask (green garment, nothing removed, subject lost) is not worth showing: ship the original frame.
    if (!lost) return { ...result, fields: { ...result.fields, bg_provider: "local" as const } };
  }

  const source = sharp(bytes).autoOrient().toColourspace("srgb");
  const [full, web] = await Promise.all([
    source.clone().webp({ quality: 90 }).toBuffer({ resolveWithObject: true }),
    source.resize(1600, 1600, { fit: "inside", withoutEnlargement: true }).webp({ quality: 80 }).toBuffer(),
  ]);
  return {
    full: full.data,
    web,
    fields: {
      width: full.info.width,
      height: full.info.height,
      bytes_cutout: full.data.byteLength,
      bytes_web: web.byteLength,
      dominant_colors: [],
      cutout_quality: null,
      needs_review: false,
      bg_provider: null,
    },
  };
}
