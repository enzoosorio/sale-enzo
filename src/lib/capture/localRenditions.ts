import sharp from "sharp";
import type { ShotRole } from "@/lib/catalog/schema";
import { photoTreatment } from "./photoState";
import { encodeServerCutout, prepareCutoutInput } from "./serverCutout";

export type CutoutEngine = (jpeg: Buffer) => Promise<ArrayBuffer>;

/** Produces media bytes and row fields without touching storage or the queue. */
export async function makeLocalRenditions(bytes: Uint8Array, role: ShotRole | null, cutout: CutoutEngine) {
  if (photoTreatment(role) === "cutout") {
    const input = await prepareCutoutInput(bytes);
    const result = await encodeServerCutout(await cutout(input));
    return { ...result, fields: { ...result.fields, bg_provider: "local" as const } };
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
