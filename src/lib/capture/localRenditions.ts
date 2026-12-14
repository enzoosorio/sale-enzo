import sharp from "sharp";
import type { ShotRole } from "@/lib/catalog/schema";
import { photoTreatment } from "./photoState";
import { keyBackdrop } from "./backdropKey";
import { encodeServerCutout, prepareCutoutInput } from "./serverCutout";

/** A close-up is cut out as soon as any backdrop green shows: the shop never publishes a photo with it. */
export const CLOSEUP_BACKDROP_MIN = 0.0003;

export type CutoutEngine = (jpeg: Buffer) => Promise<ArrayBuffer>;

/** Produces media bytes and row fields without touching storage or the queue. */
export async function makeLocalRenditions(bytes: Uint8Array, role: ShotRole | null, cutout: CutoutEngine) {
  if (photoTreatment(role) === "cutout") {
    const input = await prepareCutoutInput(bytes);
    const result = await encodeServerCutout(await cutout(input));
    return { ...result, fields: { ...result.fields, bg_provider: "local" as const } };
  }

  // Close-ups: the garment fills the frame, so a shape model (BiRefNet) drops most of it and keeps
  // backdrop the garment encloses. The backdrop is a known green: remove it by colour instead,
  // keeping the framing. The model is not used here.
  const { data: thumb, info: thumbInfo } = await sharp(bytes).autoOrient().resize(384, 384, { fit: "inside" })
    .ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const backdropSeen = keyBackdrop(new Uint8ClampedArray(thumb), thumbInfo.width, thumbInfo.height).share >= CLOSEUP_BACKDROP_MIN;
  if (backdropSeen) {
    const input = await prepareCutoutInput(bytes);
    const opaque = await sharp(input).ensureAlpha().png().toBuffer();
    const result = await encodeServerCutout(new Uint8Array(opaque).buffer, { keepFrame: true, source: input });
    if (result.fields.cutout_quality.verdict !== "failed") {
      return { ...result, fields: { ...result.fields, bg_provider: "local" as const } };
    }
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
      // Backdrop is visible but the cutout could not be trusted: a person must look, never ship green silently.
      needs_review: backdropSeen,
      bg_provider: null,
    },
  };
}
