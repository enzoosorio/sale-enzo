import { randomUUID } from "node:crypto";
import { freshRenditionKeys, isKeyForSku } from "@/lib/storage/keys";
import type { DraftImageRow } from "@/types/staging";
import type { makeLocalRenditions } from "./localRenditions";

export type PendingPhoto = Pick<DraftImageRow,
  "id" | "draft_id" | "position" | "shot_role" | "is_main" | "updated_at" | "cutout_key" | "cutout_web_key"
> & {
  original_key: string;
  product_drafts: { sku: string };
};

type Renditions = Awaited<ReturnType<typeof makeLocalRenditions>>;
type RenditionRow = Renditions["fields"] & ReturnType<typeof freshRenditionKeys>;

export interface LocalPhotoJobIO {
  claim(photo: PendingPhoto): Promise<string | null>;
  render(photo: PendingPhoto): Promise<Renditions>;
  put(key: string, bytes: Uint8Array): Promise<void>;
  remove(keys: string[]): Promise<void>;
  finish(photo: PendingPhoto, lease: string, fields: RenditionRow): Promise<"done" | "lost" | "retry">;
  fail(photo: PendingPhoto, lease: string, reason: string): Promise<boolean>;
  warn(message: string): void;
}

export async function processLocalPhoto(photo: PendingPhoto, io: LocalPhotoJobIO) {
  const lease = await io.claim(photo);
  if (!lease) return "skipped";
  const sku = photo.product_drafts.sku;
  const generated: string[] = [];
  const remove = async (keys: string[]) => {
    if (!keys.length) return;
    try {
      await io.remove(keys);
    } catch {
      io.warn(`No se pudo limpiar el almacenamiento de la foto ${photo.id}.`);
    }
  };

  let fields: RenditionRow;
  try {
    const keys = freshRenditionKeys(photo.original_key, sku, photo.position, randomUUID());
    const result = await io.render(photo);
    generated.push(keys.cutout_key, keys.cutout_web_key);
    // Let both uploads settle before cleaning up an incomplete pair.
    const uploads = await Promise.allSettled([
      io.put(keys.cutout_key, result.full),
      io.put(keys.cutout_web_key, result.web),
    ]);
    for (const upload of uploads) {
      if (upload.status === "rejected") throw upload.reason;
    }
    fields = { ...result.fields, ...keys };
  } catch (error) {
    await remove(generated);
    const reason = error instanceof Error ? error.message : "Error desconocido";
    return await io.fail(photo, lease, `La PC no pudo procesar la foto. ${reason}`.slice(0, 500)) ? "failed" : "skipped";
  }

  // If a request fails after it may have committed, keep its objects. Deleting
  // them on an ambiguous response could break the rendition now in the row.
  let status = await io.finish(photo, lease, fields);
  for (let retry = 0; status === "retry" && retry < 2; retry++) {
    status = await io.finish(photo, lease, fields);
  }
  if (status !== "done") {
    await remove(generated);
    if (status === "retry" && await io.fail(photo, lease, "El borrador cambió. Reintenta el procesamiento en la PC.")) {
      return "failed";
    }
    return "skipped";
  }

  await remove([photo.cutout_key, photo.cutout_web_key].filter((key): key is string =>
    !!key && /^(cutout|web)\//.test(key) && isKeyForSku(key, sku)));
  return fields.needs_review ? "review" : "done";
}
