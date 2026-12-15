import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createHash } from "node:crypto";
import { hasRequiredOriginals, ORIGINALS_HINT } from "@/lib/capture/photoSlots";
import { mergePromotions } from "@/lib/catalog/aiGuards";
import { applyAiFields } from "@/lib/catalog/confidence";
import { loadExtractionContext } from "@/lib/catalog/catalogContext";
import { narrowCatalog, type ExtractionContext } from "@/lib/catalog/extract";
import { buildHistory, type PublishedDraftRow } from "@/lib/catalog/history";
import { computeMissingFields, EMPTY_DRAFT_FIELDS, type DraftFields } from "@/lib/catalog/schema";
import { extractFromPhotos, withDerivedCategory, type VisionImage } from "@/lib/catalog/visionExtract";
import { extractSize } from "@/lib/catalog/sizeZoom";
import { openai, visionModel } from "@/lib/openai";
import { presignGet } from "@/lib/r2";
import { readDraft } from "@/lib/staging/readDraft";
import type { DraftImageRow } from "@/types/staging";

export class PhotoAnalysisError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

/** Analyze the originals for a caller that has already verified admin access. */
export async function analyzeDraftPhotos(client: SupabaseClient, draftId: string) {
  const db = client.schema("staging");
  const draft = await readDraft(client, draftId);
  if (!draft) throw new PhotoAnalysisError("Draft not found", 404);
  if (draft.status === "published" || draft.status === "discarded") {
    throw new PhotoAnalysisError("El borrador ya está cerrado", 409);
  }

  const originals = draft.images.filter(hasOriginal);
  if (!hasRequiredOriginals(originals)) {
    throw new PhotoAnalysisError(ORIGINALS_HINT, 400);
  }

  const hash = hashOriginals(originals);

  const cached = (draft.ai_raw as { photos?: PhotoAnalysisCache } | null)?.photos;
  if (cached?.hash === hash) {
    return {
      draft,
      warnings: [],
      suggested: cached.suggested ?? [],
      autofilled: cached.autofilled ?? [],
      dropped: cached.dropped ?? [],
    };
  }

  const base = { ...EMPTY_DRAFT_FIELDS, ...draft } as DraftFields;
  const excluded = ["description", "condition_note", "internal_notes", "main_color_hex", "secondary_colors", "specs_raw", "price_notes"];
  const current = Object.fromEntries(
    (Object.keys(base) as (keyof DraftFields)[]).filter((key) => !excluded.includes(key)).map((key) => [key, base[key]]),
  ) as Partial<DraftFields>;

  const [ctx, publishedDrafts] = await Promise.all([
    loadExtractionContext(client, { excludeDraftId: draftId }),
    loadPublishedDrafts(client),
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
    const latest = await readDraft(client, draftId);
    if (!latest || latest.status === "published" || latest.status === "discarded") {
      throw new PhotoAnalysisError("El borrador ya está cerrado", 409);
    }
    // Optional uploads may finish meanwhile. They can be included in another run.
    const latestOriginals = latest.images.filter(hasOriginal);
    if (!hasRequiredOriginals(latestOriginals) || hashOriginals(latestOriginals.filter((img) => analyzedIds.has(img.id))) !== hash) {
      throw new PhotoAnalysisError("Las fotos cambiaron. Vuelve a analizarlas.", 409);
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

    const { data: updated, error } = await db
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

    return {
      draft: await readDraft(client, draftId),
      warnings: result.warnings,
      suggested,
      autofilled,
      dropped,
    };
  }
  throw new PhotoAnalysisError("El borrador cambió mientras se guardaba el análisis. Vuelve a intentarlo.", 409);
}

/**
 * Replaces the single-read size with the measured pipeline (two reads that must agree at >= 0.9,
 * then a zoomed pass with the stronger size model when empty). Skipped when the owner already
 * has a size. A failure here never fails the analysis: the size is simply left out.
 */
export async function withReliableSize(
  result: Awaited<ReturnType<typeof extractFromPhotos>>,
  input: { images: VisionImage[]; originals: Array<DraftImageRow & { original_key: string }>; visionCtx: ExtractionContext; current: Partial<DraftFields> },
): Promise<Awaited<ReturnType<typeof extractFromPhotos>>> {
  const detail = input.originals.find((i) => i.shot_role === "label") ?? input.originals.find((i) => i.shot_role === "detail");
  if (input.current.size || !detail) return result;

  const { fields, confidence, evidence, warnings } = { ...result, fields: { ...result.fields }, confidence: { ...result.confidence }, evidence: { ...result.evidence }, warnings: [...result.warnings] };
  delete fields.size;
  delete confidence.size;
  evidence.size = "";
  try {
    const size = await extractSize(openai(), input.visionCtx, input.images, async () => {
      const res = await fetch(await presignGet(detail.original_key, undefined, 300));
      return res.ok ? new Uint8Array(await res.arrayBuffer()) : null;
    });
    if (size.size) {
      fields.size = size.size;
      confidence.size = Math.min(...size.reads.filter((r) => r.size === size.size).map((r) => r.confidence ?? 1));
      evidence.size = size.reads.find((r) => r.size === size.size)?.evidence ?? "";
    }
  } catch (error) {
    warnings.push(`No se pudo leer la talla de las fotos: ${error instanceof Error ? error.message : "error desconocido"}.`);
  }
  return { ...result, fields, confidence, evidence, warnings };
}

function hasOriginal(image: DraftImageRow): image is DraftImageRow & { original_key: string } {
  return !!image.original_key;
}

function hashOriginals(images: readonly DraftImageRow[]) {
  const keys = images.map((i) => `${i.id}:${i.original_key}:${i.shot_role ?? ""}`).sort();
  return createHash("sha256").update(keys.join("\n")).digest("hex");
}

/** Published drafts with their ai_raw payloads, newest first: history learning material. */
async function loadPublishedDrafts(client: SupabaseClient): Promise<PublishedDraftRow[]> {
  const { data, error } = await client.schema("staging")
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
