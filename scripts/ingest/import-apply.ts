import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { hasRequiredOriginals } from "@/lib/capture/photoSlots";
import { analyzeDraftPhotos } from "@/lib/catalog/analyzeDraftPhotos";
import { computeMissingFields, EMPTY_DRAFT_FIELDS } from "@/lib/catalog/schema";
import { driveImportSource, type DriveImport } from "@/lib/ingest/importSource";
import { putObject } from "@/lib/r2";
import { readDraft } from "@/lib/staging/readDraft";
import { imageKey, ORIGINAL_IMAGE_EXTENSIONS } from "@/lib/storage/keys";
import { openPhotoAdmin, requirePhotoEnv } from "../photos/admin";
import { readImportPhoto, type ImportGarment } from "./import-plan";
import { sha256 } from "./photo";

function message(error: unknown) {
  return error instanceof Error ? error.message : "Fallo desconocido.";
}

/** Deterministic UUID v8 over namespaced bytes, compatible with draft and image IDs. */
export function importId(value: string) {
  const hash = createHash("sha256").update(value).digest();
  hash[6] = (hash[6] & 0x0f) | 0x80;
  hash[8] = (hash[8] & 0x3f) | 0x80;
  const hex = hash.subarray(0, 16).toString("hex");
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
}

function assignImageIds(draftId: string, photos: ImportGarment["photos"]) {
  const counts = new Map<string, number>();
  return photos.map((photo) => {
    const duplicate = (counts.get(photo.hash) ?? 0) + 1;
    counts.set(photo.hash, duplicate);
    return { ...photo, id: importId(`drive-image:v1:${draftId}:${photo.hash}:${duplicate}`) };
  });
}

async function importGarment(client: SupabaseClient, root: string, batch: string, garment: ImportGarment, analyze: boolean) {
  const db = client.schema("staging");
  const draftId = importId(`drive-draft:v1:${garment.fingerprint}`);
  const photos = assignImageIds(draftId, garment.photos);
  const errors: string[] = [];
  let draft = await readDraft(client, draftId);
  if (!draft) {
    const source: DriveImport = {
      kind: "drive-import", fingerprint: garment.fingerprint, batch, folder: garment.folder,
      suggestedName: garment.suggestedName, complete: false,
    };
    const fields = { ...EMPTY_DRAFT_FIELDS, match_kind: "new_product" as const };
    const inserted = await db.from("product_drafts").upsert({
      id: draftId, name: null, match_kind: fields.match_kind, status: "pending_review",
      source: "manual", source_row: source, missing_fields: computeMissingFields(fields),
    }, { onConflict: "id", ignoreDuplicates: true });
    if (inserted.error) throw new Error(inserted.error.message);
    draft = await readDraft(client, draftId);
  }
  const source = driveImportSource(draft?.source_row);
  if (!draft || source?.fingerprint !== garment.fingerprint) {
    throw new Error("La huella coincide con un borrador de otro origen.");
  }
  const result = { folder: garment.folder, sku: draft.sku, pendingPhotos: 0, analysis: "sin solicitar", errors };
  if (draft.status === "published" || draft.status === "discarded") return { ...result, analysis: "borrador cerrado" };

  if (!source.complete) {
    // Reserve all positions together. A retry uses the original reservations by
    // image ID (content), including if filenames or their order later change.
    if (!draft.images.length) {
      const reserved = await db.from("draft_images").upsert(photos.map((photo) => ({
        id: photo.id, draft_id: draftId, position: photo.position, shot_role: photo.role,
        is_main: photo.role === "front", status: "pending",
      })), { onConflict: "id", ignoreDuplicates: true });
      if (reserved.error) throw new Error(reserved.error.message);
      draft = await readDraft(client, draftId);
    }
    if (!draft || draft.status === "published" || draft.status === "discarded") throw new Error("El borrador ya está cerrado.");
    const images = new Map(draft.images.map((photo) => [photo.id, photo]));
    for (const photo of photos) {
      const row = images.get(photo.id);
      if (!row) {
        errors.push(`${photo.path}: la reserva se eliminó del borrador.`);
        continue;
      }
      if (row.original_key) continue;
      try {
        if (photo.issue || !photo.contentType) throw new Error(photo.issue ?? "Formato de imagen no compatible.");
        const bytes = await readImportPhoto(root, photo.path);
        if (sha256(bytes) !== photo.hash) throw new Error("La foto cambió desde la previsualización.");
        const key = imageKey("original", "uncategorized", draft.sku, row.position)
          .replace(/\.jpg$/, `-${row.id}.${ORIGINAL_IMAGE_EXTENSIONS[photo.contentType]}`);
        await putObject("originals", key, bytes, photo.contentType);
        const stored = await db.from("draft_images").update({
          original_key: key, bytes_original: bytes.length, status: "pending", error: null,
        }).eq("id", row.id).eq("draft_id", draftId).is("original_key", null);
        if (stored.error) throw new Error(stored.error.message);
      } catch (error) {
        errors.push(`${photo.path}: ${message(error)}`);
        // Keep the same row and object key for retries. If the prior update
        // committed, the guard preserves the original and S2 can pick it up.
        const failed = await db.from("draft_images")
          .update({ status: "failed", error: "El importador no pudo registrar el original. Vuelve a ejecutar la importación." })
          .eq("id", row.id).eq("draft_id", draftId).is("original_key", null);
        if (failed.error) errors.push(`${photo.path}: ${failed.error.message}`);
      }
    }
    draft = await readDraft(client, draftId);
    if (!draft) throw new Error("Se eliminó el borrador durante la subida.");
    const storedIds = new Set(draft.images.filter((image) => image.original_key).map((image) => image.id));
    result.pendingPhotos = photos.filter((photo) => !storedIds.has(photo.id)).length;
    if (result.pendingPhotos) {
      errors.push(`Quedan ${result.pendingPhotos} originales pendientes de registrar.`);
      return result;
    }
    const marked = await db.from("product_drafts").update({ source_row: { ...source, complete: true } })
      .eq("id", draftId).in("status", ["pending_review", "capturing", "approved"]);
    if (marked.error) throw new Error(marked.error.message);
  }

  if (analyze && hasRequiredOriginals(draft.images)) {
    try {
      await analyzeDraftPhotos(client, draftId);
      result.analysis = "registrado";
    } catch (error) {
      result.analysis = "pendiente";
      errors.push(`Análisis: ${message(error)}`);
    }
  } else if (analyze) {
    result.analysis = "pendiente de frente o detalle";
  }
  return result;
}

export async function importGarments(root: string, batch: string, garments: ImportGarment[], analyze: boolean) {
  for (const key of ["R2_ACCOUNT_ID", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "R2_BUCKET_ORIGINALS"]) requirePhotoEnv(key);
  const client = await openPhotoAdmin();
  try {
    const results = [];
    for (const garment of garments) {
      try {
        results.push(await importGarment(client, root, batch, garment, analyze));
      } catch (error) {
        results.push({ folder: garment.folder, errors: [message(error)] });
      }
    }
    return results;
  } finally {
    await client.auth.stopAutoRefresh();
  }
}
