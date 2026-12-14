import { computeMissingFields } from "@/lib/catalog/schema";
import { makeLocalRenditions, type CutoutEngine } from "@/lib/capture/localRenditions";
import { STALE_PROCESSING_MS } from "@/lib/capture/photoState";
import { deleteObjects, getObjectBytes, putObject } from "@/lib/r2";
import type { DraftRow } from "@/types/staging";
import type { LocalPhotoJobIO, PendingPhoto } from "@/lib/capture/localPhotoJob";
import { openPhotoAdmin, requirePhotoEnv } from "./admin";
import { sourceBytes } from "./local-tools";

export async function openPhotoQueue(write: boolean) {
  if (write) {
    for (const key of ["R2_ACCOUNT_ID", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "R2_BUCKET_ORIGINALS", "R2_BUCKET_MEDIA"]) {
      requirePhotoEnv(key);
    }
  }
  const client = await openPhotoAdmin();
  const db = client.schema("staging");
  try {
    if (write) {
      // A null draft cannot match a row. Check both the migration and access
      // before claiming jobs, so an incomplete rollout leaves the queue alone.
      const ready = await db.rpc("finish_local_draft_image", {
        image_id: null,
        draft_id_arg: null,
        claim_at: null,
        original_key_arg: null,
        rendition: {},
        draft_read_at: null,
        computed_missing_fields: null,
      });
      if (ready.error || ready.data !== "lost") {
        throw new Error(`No está disponible la migración del procesador local. ${ready.error?.message ?? ""}`);
      }
    }
  } catch (error) {
    await client.auth.stopAutoRefresh();
    throw error;
  }

  const list = async (limit: number): Promise<PendingPhoto[]> => {
    const cutoff = new Date(Date.now() - STALE_PROCESSING_MS).toISOString();
    const { data, error } = await db.from("draft_images")
      .select("id,draft_id,position,shot_role,is_main,updated_at,original_key,cutout_key,cutout_web_key,product_drafts!inner(sku)")
      .not("original_key", "is", null)
      .not("product_drafts.status", "in", "(published,discarded)")
      .or(`status.eq.pending,and(status.eq.processing,updated_at.lt.${cutoff})`)
      .order("updated_at")
      .order("id")
      .limit(limit)
      .returns<PendingPhoto[]>();
    if (error) throw new Error(error.message);
    return data;
  };

  const jobIO = (cutout: CutoutEngine, toolsDir: string): LocalPhotoJobIO => ({
    async claim(photo) {
      const { data, error } = await db.from("draft_images").update({ status: "processing", error: null })
        .eq("id", photo.id).eq("updated_at", photo.updated_at).eq("original_key", photo.original_key)
        .in("status", ["pending", "processing"]).select("updated_at").maybeSingle();
      if (error) throw new Error(error.message);
      return data?.updated_at ?? null;
    },
    async render(photo) {
      const { bytes } = await getObjectBytes("originals", photo.original_key);
      return makeLocalRenditions(await sourceBytes(bytes, photo.original_key, toolsDir), photo.shot_role, cutout);
    },
    put: (key, bytes) => putObject("media", key, bytes, "image/webp"),
    remove: (keys) => deleteObjects("media", keys),
    async finish(photo, lease, fields) {
      let draftReadAt: string | null = null;
      let missing: string[] | null = null;
      if (photo.is_main && fields.dominant_colors.length) {
        const { data, error } = await db.from("product_drafts").select("*").eq("id", photo.draft_id)
          .limit(1).overrideTypes<DraftRow[], { merge: false }>();
        if (error) throw new Error(error.message);
        const draft = data[0];
        if (!draft) return "lost";
        draftReadAt = draft.updated_at;
        missing = computeMissingFields({ ...draft, main_color_hex: fields.dominant_colors[0] });
      }
      const { data, error } = await db.rpc("finish_local_draft_image", {
        image_id: photo.id,
        draft_id_arg: photo.draft_id,
        claim_at: lease,
        original_key_arg: photo.original_key,
        rendition: fields,
        draft_read_at: draftReadAt,
        computed_missing_fields: missing,
      });
      if (error) throw new Error(error.message);
      if (data !== "done" && data !== "lost" && data !== "retry") {
        throw new Error("Respuesta inesperada al guardar la foto.");
      }
      return data;
    },
    async fail(photo, lease, reason) {
      const { data, error } = await db.from("draft_images").update({ status: "failed", error: reason })
        .eq("id", photo.id).eq("updated_at", lease).eq("original_key", photo.original_key)
        .eq("status", "processing").select("id").maybeSingle();
      if (error) throw new Error(error.message);
      return !!data;
    },
    warn: console.warn,
  });

  return { list, jobIO, close: () => client.auth.stopAutoRefresh() };
}
