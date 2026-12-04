import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { updateDraft } from "@/actions/admin/staging";
import { getAdminUserId } from "@/lib/auth/isAdmin";
import { removeBackgroundViaReplicate } from "@/lib/bg/replicateServer";
import { encodeServerCutout, prepareCutoutInput } from "@/lib/capture/serverCutout";
import { deleteObjects, getObjectBytes, putObject } from "@/lib/r2";
import { draftCategorySlug, getDraft, staging } from "@/lib/staging/db";
import { imageKey } from "@/lib/storage/keys";
import type { DraftImageRow } from "@/types/staging";

export const runtime = "nodejs";
export const maxDuration = 120;

const Body = z.object({ draftId: z.uuid(), imageId: z.uuid(), force: z.boolean().optional() });

export async function POST(req: Request) {
  if (!(await getAdminUserId())) return Response.json({ error: "Sesión de administrador requerida" }, { status: 401 });
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "Solicitud inválida" }, { status: 400 });

  const { draftId, imageId, force } = parsed.data;
  const context: { draftId: string; imageId: string; sku?: string } = { draftId, imageId };
  const started = Date.now();
  let stage = "load_draft";
  let claimedOriginal: string | undefined;
  let previousStatus: DraftImageRow["status"] = "failed";
  let httpStatus = 500;
  let upstreamStatus: number | undefined;
  let message = "No se pudo procesar el recorte";

  try {
    const draft = await getDraft(draftId);
    const image = draft?.images.find(({ id }) => id === imageId);
    if (!draft || !image) return Response.json({ error: "Foto no encontrada" }, { status: 404 });
    context.sku = draft.sku;
    if (draft.status === "published" || draft.status === "discarded" || !image.original_key) {
      return Response.json({ error: "La foto requiere un original guardado y un borrador abierto" }, { status: 409 });
    }
    if (!force && image.status === "done" && image.cutout_web_key) return Response.json({ image });
    if (image.status === "processing" && Date.now() - Date.parse(image.updated_at) < maxDuration * 1000) {
      return Response.json({ error: "El recorte sigue en curso. Espera un momento y vuelve a intentar." }, { status: 409 });
    }

    stage = "claim";
    previousStatus = image.cutout_web_key ? "done" : "failed";
    const claim = await staging().from("draft_images").update({ status: "processing", error: null })
      .eq("id", imageId).eq("updated_at", image.updated_at).select("updated_at").maybeSingle();
    if (claim.error) throw claim.error;
    if (!claim.data) return Response.json({ error: "La foto cambió. Vuelve a intentar." }, { status: 409 });
    claimedOriginal = image.original_key;
    console.info("capture.cutout.started", context);

    stage = "provider_config";
    const token = process.env.REPLICATE_API_TOKEN;
    const version = process.env.REPLICATE_BG_VERSION;
    if (!token || !version) {
      httpStatus = 503;
      message = "El servicio de recorte todavía no está configurado";
      throw new Error("Missing Replicate configuration");
    }

    stage = "read_original";
    const original = await getObjectBytes("originals", image.original_key);
    stage = "prepare_original";
    const input = await prepareCutoutInput(original.bytes);
    stage = "replicate";
    const result = await removeBackgroundViaReplicate(input, "image/jpeg", { token, version, deadlineMs: 65_000 });
    if (!result.ok) {
      upstreamStatus = result.upstreamStatus;
      httpStatus = result.status === 504 ? 504 : 502;
      message = httpStatus === 504 ? "El servicio de recorte tardó demasiado" : "El servicio de recorte no pudo procesar la foto";
      throw new Error("Replicate processing failed");
    }

    stage = "encode";
    const { full, web, fields } = await encodeServerCutout(result.png);
    const category = await draftCategorySlug(draft);
    const generation = randomUUID();
    const fullKey = imageKey("cutout", category, draft.sku, image.position).replace(/\.webp$/, `-${generation}.webp`);
    const webKey = imageKey("web", category, draft.sku, image.position).replace(/\.webp$/, `-${generation}.webp`);

    stage = "upload_renditions";
    const uploaded = await Promise.allSettled([
      putObject("media", fullKey, full, "image/webp"),
      putObject("media", webKey, web, "image/webp"),
    ]);
    const failed = uploaded.find((write) => write.status === "rejected");
    const removeUnusedRenditions = () => deleteObjects("media", [fullKey, webKey]).catch(() => {
      console.warn("capture.cutout.cleanup_failed", context);
    });
    if (failed) {
      await removeUnusedRenditions();
      throw failed.reason;
    }

    stage = "save_renditions";
    const saved = await staging().from("draft_images").update({
      ...fields, cutout_key: fullKey, cutout_web_key: webKey, bg_provider: "replicate", status: "done", error: null,
    }).eq("id", imageId).eq("original_key", claimedOriginal).eq("status", "processing").select("*").maybeSingle();
    if (saved.error) {
      await removeUnusedRenditions();
      throw saved.error;
    }
    if (!saved.data) {
      await removeUnusedRenditions();
      return Response.json({ error: "La foto cambió. Vuelve a intentar." }, { status: 409 });
    }

    const updated = saved.data as DraftImageRow;
    const [main, ...secondary] = fields.dominant_colors;
    if (updated.is_main && main) {
      try {
        const colors = await updateDraft(draftId, { main_color_hex: main, secondary_colors: secondary.slice(0, 3) });
        if (!colors.success) console.warn("capture.cutout.colors_failed", context);
      } catch {
        console.warn("capture.cutout.colors_failed", context);
      }
    }
    revalidatePath(`/admin/staging/${draftId}`);
    console.info("capture.cutout.done", { ...context, elapsedMs: Date.now() - started, verdict: fields.cutout_quality.verdict });
    return Response.json({ image: updated });
  } catch (error) {
    console.error("capture.cutout.failed", {
      ...context, stage, status: httpStatus, upstreamStatus, elapsedMs: Date.now() - started,
      errorType: error instanceof Error ? error.name : "DatabaseError",
    });
    if (claimedOriginal) {
      try {
        const restored = await staging().from("draft_images").update({ status: previousStatus, error: message })
          .eq("id", imageId).eq("original_key", claimedOriginal).eq("status", "processing");
        if (restored.error) console.warn("capture.cutout.restore_failed", context);
      } catch {
        console.warn("capture.cutout.restore_failed", context);
      }
    }
    return Response.json({ error: message }, { status: httpStatus });
  }
}
