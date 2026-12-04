import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getAdminUserId } from "@/lib/auth/isAdmin";
import { hasRequiredOriginals } from "@/lib/capture/photoSlots";
import { mergePromotions } from "@/lib/catalog/aiGuards";
import { applyAiFields } from "@/lib/catalog/confidence";
import { loadExtractionContext } from "@/lib/catalog/catalogContext";
import { narrowCatalog } from "@/lib/catalog/extract";
import { buildHistory, type PublishedDraftRow } from "@/lib/catalog/history";
import { computeMissingFields, EMPTY_DRAFT_FIELDS, type DraftFields } from "@/lib/catalog/schema";
import { extractFromPhotos, withDerivedCategory, type VisionImage } from "@/lib/catalog/visionExtract";
import { openai, visionModel } from "@/lib/openai";
import { presignGet } from "@/lib/r2";
import { getDraft, staging } from "@/lib/staging/db";
import { supabaseAdmin } from "@/utils/supabase/supabase-admin";
import type { DraftImageRow } from "@/types/staging";

export const runtime = "nodejs";
/** One vision call takes 5-8 s (measured on 14 photos); leave room for a slow model day. Same as /retouch. */
export const maxDuration = 60;

const BodySchema = z.object({
  draftId: z.uuid(),
});

/**
 * Photos → vision extraction → confidence policy → merged draft.
 * One call per analysis; the result is cached under ai_raw.photos keyed by a
 * hash of the original image keys, so re-analyzing an unchanged set is free.
 */
export async function POST(req: Request) {
  if (!(await getAdminUserId())) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const parsed = BodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.message }, { status: 400 });
  const { draftId } = parsed.data;

  const draft = await getDraft(draftId);
  if (!draft) return NextResponse.json({ error: "Draft not found" }, { status: 404 });
  if (draft.status === "published" || draft.status === "discarded") {
    return NextResponse.json({ error: "El borrador ya está cerrado" }, { status: 409 });
  }

  const originals = draft.images.filter(hasOriginal);
  if (!hasRequiredOriginals(originals)) {
    return NextResponse.json({ error: "Sube los originales de frente y espalda para analizar" }, { status: 400 });
  }

  const hash = hashOriginals(originals);

  const cached = (draft.ai_raw as { photos?: PhotoAnalysisCache } | null)?.photos;
  if (cached?.hash === hash) {
    return NextResponse.json({
      draft,
      warnings: [],
      suggested: cached.suggested ?? [],
      autofilled: cached.autofilled ?? [],
      dropped: cached.dropped ?? [],
    });
  }

  const base = { ...EMPTY_DRAFT_FIELDS, ...draft } as DraftFields;
  const current = Object.fromEntries(
    (Object.keys(base) as (keyof DraftFields)[]).filter((k) => !["description", "condition_note", "internal_notes", "main_color_hex", "secondary_colors", "specs_raw", "price_notes"].includes(k)).map((k) => [k, base[k]]),
  ) as Partial<DraftFields>;

  try {
    const [ctx, publishedDrafts] = await Promise.all([
      loadExtractionContext(supabaseAdmin, { excludeDraftId: draftId }),
      loadPublishedDrafts(),
    ]);

    // Few-shot material: only useful when the owner already typed a name/brand.
    // Photos barely need the catalog, so keep the prompt small.
    const hint = `${current.brand ?? ""} ${current.name ?? ""}`;
    const visionCtx = { ...ctx, catalog: narrowCatalog(ctx.catalog, hint, 60) };
    const history = buildHistory(visionCtx, draft, publishedDrafts);

    // Presigned URLs are short-lived secrets: build them, use them, never log them.
    const images: VisionImage[] = await Promise.all(originals.map(async (img) => ({
      url: await presignGet(img.original_key, undefined, 300),
      role: img.shot_role,
    })));

    const result = await extractFromPhotos(
      openai(),
      visionCtx,
      {
        images,
        current,
        hints: ["front primero"],
        examples: history.examples,
        corrections: history.corrections,
      },
      visionModel(),
    );

    // Photos come first, so the draft has no name yet: similarity is only
    // meaningful once the vision model has named the piece. Promotions are
    // computed against the full catalog (not the trimmed prompt one).
    const promotions = buildHistory(
      ctx,
      { name: result.fields.name ?? draft.name, brand: result.fields.brand ?? draft.brand },
      publishedDrafts,
    ).promotions;

    // Historical promotions fill gaps the vision model left, without overriding
    // what it saw with equal or higher confidence (and never user values).
    const inherited = mergePromotions(result, promotions);

    // subcategory_id (seen or promoted) must carry its parent category along.
    const { fields: mergedFields, confidence: mergedConfidence } = withDerivedCategory(inherited.fields, inherited.confidence, ctx);

    const analyzedIds = new Set(originals.map((img) => img.id));
    // The user can keep editing while vision runs. Merge against the latest
    // fields and retry the write if another draft update wins the race.
    for (let attempt = 0; attempt < 3; attempt++) {
      const latest = await getDraft(draftId);
      if (!latest || latest.status === "published" || latest.status === "discarded") {
        return NextResponse.json({ error: "El borrador ya está cerrado" }, { status: 409 });
      }
      // Optional uploads may finish meanwhile. They can be included in another run.
      const latestOriginals = latest.images.filter(hasOriginal);
      if (!hasRequiredOriginals(latestOriginals) || hashOriginals(latestOriginals.filter((img) => analyzedIds.has(img.id))) !== hash) {
        return NextResponse.json({ error: "Las fotos cambiaron. Vuelve a analizarlas." }, { status: 409 });
      }

      const applied = applyAiFields<DraftFields>({
        current: latest,
        fieldSource: latest.field_source ?? {},
        ai: mergedFields,
        confidence: mergedConfidence,
      });
      const { patch, nextFieldSource } = applied;
      // category_id rides along with subcategory_id: don't count it twice for the owner.
      const [suggested, autofilled, dropped] = [applied.suggested, applied.autofilled, applied.dropped].map((list) =>
        list.filter((key) => key !== "category_id"),
      );
      const existingAiRaw =
        typeof latest.ai_raw === "object" && latest.ai_raw !== null ? (latest.ai_raw as Record<string, unknown>) : {};

      const { data: updated, error } = await staging()
        .from("product_drafts")
        .update({
          ...patch,
          ai_raw: {
            ...existingAiRaw,
            photos: {
              hash,
              raw: result.raw,
              evidence: inherited.evidence,
              warnings: result.warnings,
              suggested,
              autofilled,
              dropped,
              history: {
                examples: history.examples.map((e) => e.ref),
                corrections: history.corrections.length,
                promotions,
              },
            },
          },
          field_confidence: { ...latest.field_confidence, ...mergedConfidence },
          field_source: nextFieldSource,
          missing_fields: computeMissingFields({ ...latest, ...patch }),
        })
        .eq("id", draftId)
        .eq("updated_at", latest.updated_at)
        .select("id")
        .maybeSingle();
      if (error) throw new Error(error.message);
      if (!updated) continue;

      return NextResponse.json({
        draft: await getDraft(draftId),
        warnings: result.warnings,
        suggested,
        autofilled,
        dropped,
      });
    }
    return NextResponse.json({ error: "El borrador cambió mientras se guardaba el análisis. Vuelve a intentarlo." }, { status: 409 });
  } catch (e) {
    console.error("analyze-photos failed:", e instanceof Error ? e.message : e);
    return NextResponse.json({ error: (e as Error).message }, { status: 502 });
  }
}

function hasOriginal(image: DraftImageRow): image is DraftImageRow & { original_key: string } {
  return !!image.original_key;
}

function hashOriginals(images: readonly DraftImageRow[]) {
  const keys = images.map((i) => `${i.id}:${i.original_key}:${i.shot_role ?? ""}`).sort();
  return createHash("sha256").update(keys.join("\n")).digest("hex");
}

/** Published drafts with their ai_raw payloads, newest first: history learning material. */
async function loadPublishedDrafts(): Promise<PublishedDraftRow[]> {
  const { data, error } = await staging()
    .from("product_drafts")
    .select("*")
    .eq("status", "published")
    .order("published_at", { ascending: false })
    .limit(200);
  if (error) throw new Error(`publishedDrafts: ${error.message}`);
  return (data ?? []) as PublishedDraftRow[];
}

interface PhotoAnalysisCache {
  hash?: string;
  suggested?: string[];
  autofilled?: string[];
  dropped?: string[];
}
