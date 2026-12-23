import { NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getAdminUserId } from "@/lib/auth/isAdmin";
import { compareIroned } from "@/lib/capture/ironCheck";
import { getObjectBytes, putObject } from "@/lib/r2";
import { protectedIronEnabled } from "@/lib/retouch/config";
import { localQwenStatus, qwenLocalProvider } from "@/lib/retouch/comfyLocal";
import { ironFailureMessage } from "@/lib/retouch/failureMessage";
import { geminiProvider, PROTECTED_IRON_PROMPT } from "@/lib/retouch/gemini";
import { IRON_MODELS, ironModelSchema } from "@/lib/retouch/models";
import { applyProtectedIron, boxesInCutout, encodeProtectedIron, extractIronGuide, prepareIronInput } from "@/lib/retouch/protectedIron";
import { ironBlockReason } from "@/lib/retouch/rules";
import { RetouchError } from "@/lib/retouch/types";
import { ironRequestSchema, resolveTuning } from "@/lib/retouch/tuning";
import { draftCategorySlug, staging } from "@/lib/staging/db";
import { imageKey } from "@/lib/storage/keys";
import type { DraftImageRow } from "@/types/staging";

export const runtime = "nodejs";
// Detection (55 s) and generation (120 s) run one after the other.
export const maxDuration = 200;

const BodySchema = z.object({ draftId: z.uuid(), imageId: z.uuid() });

/** Store only the protected rendition. The owner still has to accept it. */
export async function POST(req: Request) {
  if (!(await getAdminUserId())) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!protectedIronEnabled()) {
    return NextResponse.json({ error: "El planchado protegido está pendiente de validación." }, { status: 503 });
  }
  const payload = await req.json().catch(() => null);
  const parsed = BodySchema.safeParse(payload);
  if (!parsed.success) return NextResponse.json({ error: parsed.error.message }, { status: 400 });
  // "strong" and "custom" are retries for a photo whose first ironing did not convince; zones are kept as they are.
  const request = ironRequestSchema.safeParse(payload);
  if (!request.success) return NextResponse.json({ error: request.error.message }, { status: 400 });
  const { draftId, imageId } = parsed.data;
  const tuning = resolveTuning(request.data);
  // The model is the other axis of the selector: it decides who makes the guide (see models.ts). A model that
  // cannot run here is refused before an attempt is counted or anything is billed.
  const model = ironModelSchema.safeParse((payload as { model?: unknown } | null)?.model);
  if (!model.success) return NextResponse.json({ error: "Modelo de planchado desconocido." }, { status: 400 });
  if (IRON_MODELS[model.data].local) {
    const status = await localQwenStatus();
    if (!status.available) return NextResponse.json({ error: status.reason }, { status: 503 });
  }

  const db = staging();
  const [{ data, error }, { data: draft }] = await Promise.all([
    db.from("draft_images").select("*").eq("id", imageId).maybeSingle(),
    db.from("product_drafts").select("status, sku, category_id").eq("id", draftId).maybeSingle(),
  ]);
  const image = data as DraftImageRow | null;
  if (error || !image || image.draft_id !== draftId) {
    return NextResponse.json({ error: "Image not found" }, { status: 404 });
  }
  if (!draft || draft.status === "published" || draft.status === "discarded") {
    return NextResponse.json({ error: "Draft is closed" }, { status: 409 });
  }
  const blocked = ironBlockReason(image);
  if (blocked || !image.cutout_key) {
    return NextResponse.json({ error: blocked ?? "La foto necesita un recorte" }, { status: 409 });
  }

  const cutoutKey = image.cutout_key;
  const readInput = async () => {
    const { bytes } = await getObjectBytes("media", cutoutKey);
    return { bytes, input: await prepareIronInput(bytes) };
  };
  const prepared = await readInput().catch((e: unknown) => {
    console.error("retouch input:", e);
    return null;
  });
  if (!prepared) return NextResponse.json({ error: "No se pudo preparar el recorte para planchar" }, { status: 422 });

  // Count the generation first. The version guard makes a double click lose the race instead of paying twice.
  const gemini = geminiProvider(undefined, undefined, undefined, PROTECTED_IRON_PROMPT);
  const version = image.ironed_version + 1;
  // Boxes always come from the Gemini detector; only the guide changes with the model.
  const provider = model.data === "qwen-local" ? qwenLocalProvider(gemini, { attempt: version }) : gemini;
  const category = await draftCategorySlug(draft);
  const { data: claimed } = await db
    .from("draft_images")
    .update({ ironed_status: "pending", ironed_version: version })
    .eq("id", imageId)
    .eq("ironed_version", image.ironed_version)
    .eq("updated_at", image.updated_at)
    .select("updated_at")
    .maybeSingle();
  if (!claimed) return NextResponse.json({ error: "La foto cambió. Vuelve a abrirla para planchar." }, { status: 409 });

  try {
    const { bytes, input } = prepared;
    const boxes = await provider.protect(input);
    const guide = await provider.iron(input);
    const aligned = await extractIronGuide(guide.bytes, input);
    const protectedImage = await applyProtectedIron(bytes, aligned, [...boxesInCutout(boxes, input), ...request.data.zones], tuning);
    const [full, web, colors] = await encodeProtectedIron(protectedImage);
    const fullKey = imageKey("ironed", category, draft.sku, image.position, version);
    const webKey = imageKey("ironed-web", category, draft.sku, image.position, version);
    const { width, height } = protectedImage;
    const check = compareIroned(
      { width, height, colors: image.dominant_colors },
      { width, height, colors },
      image.cutout_quality?.verdict,
    );

    await Promise.all([putObject("media", fullKey, full, "image/webp"), putObject("media", webKey, web, "image/webp")]);
    const { data: saved, error: saveError } = await db.from("draft_images")
      .update({
        ironed_status: "ready",
        ironed_provider: provider.name,
        ironed_check: { ...check, protected: true },
        ironed_key: fullKey,
        ironed_web_key: webKey,
      })
      .eq("id", imageId)
      .eq("ironed_version", version)
      .eq("ironed_status", "pending")
      .eq("updated_at", claimed.updated_at)
      .select("id")
      .maybeSingle();
    if (saveError || !saved) throw new Error(saveError?.message ?? "La foto cambió durante el planchado");
    revalidatePath(`/admin/staging/${draftId}`);
    return NextResponse.json({ version });
  } catch (e) {
    // A rate limit means Gemini refused before generating (nothing billed): give the attempt back so the client can retry.
    if (e instanceof RetouchError && e.status === 429) {
      await db
        .from("draft_images")
        .update({ ironed_status: image.ironed_status, ironed_version: image.ironed_version })
        .eq("id", imageId)
        .eq("ironed_version", version)
        .eq("ironed_status", "pending");
      return NextResponse.json({ error: "Gemini está al límite. Intenta de nuevo en un momento." }, { status: 429 });
    }
    // A request can be billed even if it times out or the protected rendition fails later.
    await db
      .from("draft_images")
      .update({ ironed_status: image.ironed_status === "ready" || image.ironed_status === "rejected" ? image.ironed_status : "failed" })
      .eq("id", imageId)
      .eq("ironed_version", version)
      .eq("ironed_status", "pending");
    console.error("retouch failed:", e instanceof Error ? e.message : e);
    return NextResponse.json({ error: ironFailureMessage(e) }, { status: 502 });
  }
}
