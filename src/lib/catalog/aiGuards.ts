import { CONFIDENCE, legacyConfidenceKey, LEGACY_UNCERTAIN_BELOW, type FieldSource } from "./confidence";
import type { StableAttributePromotion } from "./history";
import { GENDER_LABELS, SIZES, type Defect, type DraftFields, type Gender, type Size } from "./schema";

/**
 * What the models are allowed to write, enforced in code: a prompt asking the
 * model not to guess is no guarantee, and its confidence is self-declared.
 *
 * Pure: no DB, no network.
 */

const isEmpty = (value: unknown): boolean =>
  value === null ||
  value === undefined ||
  value === "" ||
  (Array.isArray(value) && value.length === 0) ||
  (typeof value === "object" && !Array.isArray(value) && Object.keys(value as object).length === 0);

/** Order-insensitive on object keys: jsonb doesn't keep the order the model used. */
const sameValue = (a: unknown, b: unknown): boolean => {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  const ka = Object.keys(a);
  return (
    ka.length === Object.keys(b).length &&
    ka.every((k) => sameValue((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]))
  );
};

const FIELD_NAME: Partial<Record<keyof DraftFields, string>> = {
  name: "nombre",
  brand: "marca",
  subcategory_id: "categoría",
  size: "talla",
  gender: "género",
  also_unisex: "también unisex",
  fit: "fit",
  fits_like_min: "calce desde",
  fits_like_max: "calce hasta",
  metadata: "detalles",
  tags: "tags",
  condition_score: "estado",
  price: "precio",
  compare_at_price: "precio antes",
  price_notes: "notas de precio",
  stock: "stock",
  specs_raw: "especificaciones",
  defects: "defectos",
  match_kind: "tipo de producto",
};

const fieldName = (key: keyof DraftFields) => FIELD_NAME[key] ?? key;

// ---------------------------------------------------------------------------
// Size labels
// ---------------------------------------------------------------------------

const SIZE_ALIASES: Record<string, Size> = {
  ...(Object.fromEntries(SIZES.map((s) => [s, s])) as Record<Size, Size>),
  "2XL": "XXL",
  "3XL": "XXXL",
  MEDIUM: "M",
  // Abbreviations printed on US/Canadian labels ("MD/M/M")
  SM: "S",
  MD: "M",
  LG: "L",
};

/** Youth sizes reuse the adult letters but don't mean the same thing. */
const YOUTH = /\b(YOUTH|KIDS?|BOYS?|GIRLS?|JUNIOR|JR|INFANT|TODDLER|NIÑOS?|NIÑAS?)\b/;

/**
 * Maps the literal text of a size label to the closed size list. Anything that
 * doesn't point at exactly one adult size ("M-L", "32", "YOUTH L") is null.
 */
export function parseSizeLabel(text: string | null | undefined): Size | null {
  const clean = (text ?? "")
    .normalize("NFC")
    .toUpperCase()
    // "MEN'S M": the possessive is not a size S
    .replace(/['’]S\b/g, "")
    // "X-LARGE", "EXTRA EXTRA LARGE", "SMALL"
    .replace(/\b((?:(?:EXTRA|X)[\s-]*)*)(SMALL|LARGE)\b/g, (_, extras: string, base: string) =>
      `${"X".repeat(extras.match(/EXTRA|X/g)?.length ?? 0)}${base[0]}`,
    );
  if (YOUTH.test(clean)) return null;
  const found = new Set(
    clean
      .split(/[^A-Z0-9]+/)
      .map((token) => SIZE_ALIASES[token])
      .filter((s): s is Size => !!s),
  );
  return found.size === 1 ? [...found][0] : null;
}

// ---------------------------------------------------------------------------
// Photo analysis
// ---------------------------------------------------------------------------

/** A photo can't say what a second-hand piece sells for, nor reliably how worn it is. */
export const VISION_NEVER_WRITES = ["price", "compare_at_price", "price_notes", "condition_score"] as const;

/** A wrong guess here misleads the buyer: under the autofill threshold they stay empty. */
export const VISION_STRICT_FIELDS = [
  "size",
  "brand",
  "fit",
  "gender",
  "also_unisex",
  "fits_like_min",
  "fits_like_max",
] as const;

export interface VisionGuardInput {
  fields: Partial<DraftFields>;
  confidence: Record<string, number>;
  /** Literal size text the model copied from a label photo. */
  sizeLabelText: string | null;
  hasLabelPhoto: boolean;
  /** Draft values before this run: no warning about a field that is already filled. */
  current?: Partial<DraftFields>;
}

export function guardVisionFields(input: VisionGuardInput): {
  fields: Partial<DraftFields>;
  confidence: Record<string, number>;
  warnings: string[];
} {
  const fields: Partial<DraftFields> = { ...input.fields };
  const confidence = { ...input.confidence };
  const warnings: string[] = [];
  const drop = (key: keyof DraftFields) => {
    delete fields[key];
    delete confidence[key];
  };
  const warn = (key: keyof DraftFields, message: string) => {
    if (isEmpty(input.current?.[key])) warnings.push(message);
  };

  for (const key of VISION_NEVER_WRITES) drop(key);

  const size = fields.size;
  if (size && (!input.hasLabelPhoto || parseSizeLabel(input.sizeLabelText) !== size)) {
    warn(
      "size",
      input.hasLabelPhoto
        ? `La IA propuso talla ${size}, pero no coincide con un texto legible de la etiqueta: no se aplicó.`
        : `La IA propuso talla ${size} sin foto de etiqueta: no se aplicó.`,
    );
    drop("size");
  }

  for (const key of VISION_STRICT_FIELDS) {
    const value = fields[key];
    if (isEmpty(value)) continue;
    const sure = confidence[key] ?? 0;
    if (sure >= CONFIDENCE.autofill) continue;
    if (value !== false) {
      const shown = key === "gender" ? GENDER_LABELS[value as Gender] : String(value);
      warn(key, `La IA dudaba en ${fieldName(key)} ("${shown}", ${Math.round(sure * 100)} %): no se aplicó.`);
    }
    drop(key);
  }

  return { fields, confidence, warnings };
}

export interface MergedAnalysis {
  fields: Partial<DraftFields>;
  confidence: Record<string, number>;
  evidence: Record<string, string>;
}

/**
 * Fills what the model left open with attributes inherited from similar
 * published products. Inheritance never raises the confidence of something the
 * model saw itself: a mixed value keeps the model's confidence.
 */
export function mergePromotions(seen: MergedAnalysis, promotions: StableAttributePromotion[]): MergedAnalysis {
  const fields = { ...seen.fields } as Record<string, unknown>;
  const confidence = { ...seen.confidence };
  const evidence = { ...seen.evidence };

  for (const p of promotions) {
    const value = fields[p.key];
    const sure = confidence[p.key] ?? 0;
    if (!isEmpty(value) && sure >= p.confidence) continue;

    // Too doubtful to be applied at all: only the inherited value survives.
    const usable = !isEmpty(value) && sure >= CONFIDENCE.suggest;
    if (usable && p.key === "metadata") {
      fields.metadata = { ...(p.value as object), ...(value as object) };
    } else if (usable && p.key === "tags") {
      fields.tags = [...new Set([...(p.value as string[]), ...(value as string[])])];
    } else {
      fields[p.key] = p.value;
      confidence[p.key] = p.confidence;
      evidence[p.key] = p.evidence;
    }
  }

  return { fields: fields as Partial<DraftFields>, confidence, evidence };
}

// ---------------------------------------------------------------------------
// Dictation
// ---------------------------------------------------------------------------

/** The model's grouping decision travels as one block, under the "match" confidence. */
const SEGMENTATION = ["match_kind", "target_product_id", "target_variant_id", "target_draft_id", "match_reason"] as const;
const SEGMENTATION_CHOICES = ["match_kind", "target_product_id", "target_variant_id", "target_draft_id"] as const;

export interface VoiceMergeInput {
  /** Draft values the dictation may change. */
  current: Partial<DraftFields>;
  /** Parsed extraction. */
  fields: Partial<DraftFields>;
  confidence: Record<string, number>;
  fieldSource: Record<string, FieldSource>;
  /** Keys the utterance explicitly mentions or corrects, as reported by the model. */
  mentioned: readonly string[];
}

const defectKey = (d: Defect) => `${d.type}|${d.zone.trim().toLowerCase()}`;

/**
 * Applies a dictation on top of the draft:
 * - values under the suggest threshold are not written;
 * - what the owner already decided only changes if the utterance asked for it;
 * - a recorded defect is never removed unless the utterance talks about defects.
 */
export function mergeVoiceFields(input: VoiceMergeInput): {
  patch: Partial<DraftFields>;
  /** Only the confidences of what was written: the rest of the draft keeps its own. */
  confidence: Record<string, number>;
  fieldSource: Record<string, FieldSource>;
  warnings: string[];
} {
  const { current, fields, confidence } = input;
  const mentioned = new Set(input.mentioned);
  const patch: Record<string, unknown> = {};
  const fieldSource = { ...input.fieldSource };
  const warnings: string[] = [];

  /** Confident dictation counts as the owner's word; a doubtful one stays flagged. */
  const mark = (key: string, sure: number | undefined) => {
    if ((sure ?? 1) >= LEGACY_UNCERTAIN_BELOW) fieldSource[key] = "user";
    else delete fieldSource[key];
  };
  const kept = (key: keyof DraftFields) =>
    warnings.push(`Se mantuvo tu valor en ${fieldName(key)}: el dictado no pidió cambiarlo.`);

  for (const key of Object.keys(fields) as (keyof DraftFields)[]) {
    // category_id rides along with subcategory_id
    if (key === "category_id" || (SEGMENTATION as readonly string[]).includes(key)) continue;
    let value: unknown = fields[key];
    const before: unknown = current[key];
    const asked = mentioned.has(key);
    if (isEmpty(value) || (value === false && !asked)) continue;
    // An echo of the current state is not a confirmation.
    if (sameValue(value, before) && !asked) continue;

    // The "before" price has no score of its own: it is as sure as the price.
    const sure = confidence[key === "compare_at_price" ? "price" : legacyConfidenceKey(key)];
    if (sure !== undefined && sure < CONFIDENCE.suggest) {
      warnings.push(`El dictado era dudoso en ${fieldName(key)}: no se aplicó.`);
      continue;
    }

    if (!asked && !isEmpty(before)) {
      const owned = input.fieldSource[key] === "user";
      if (key === "defects") {
        const known = new Set((before as Defect[]).map(defectKey));
        const added = (value as Defect[]).filter((d) => !known.has(defectKey(d)));
        if (added.length === 0) continue;
        value = [...(before as Defect[]), ...added];
      } else if (owned && key === "metadata") {
        value = { ...(value as object), ...(before as object) };
        if (sameValue(value, before)) {
          kept(key);
          continue;
        }
      } else if (owned) {
        kept(key);
        continue;
      }
    }

    patch[key] = value;
    mark(key, sure);
    if (key === "subcategory_id") {
      patch.category_id = fields.category_id ?? null;
      mark("category_id", sure);
    }
  }

  const proposed = fields.match_kind;
  if (proposed) {
    const asked = mentioned.has("match_kind");
    const changes = SEGMENTATION_CHOICES.some((k) => (fields[k] ?? null) !== (current[k] ?? null));
    const owned = !isEmpty(current.match_kind) && SEGMENTATION_CHOICES.some((k) => input.fieldSource[k] === "user");
    const sure = confidence.match;
    if (!asked && owned) {
      if (changes) kept("match_kind");
    } else if (sure !== undefined && sure < CONFIDENCE.suggest) {
      if (changes) warnings.push(`El dictado era dudoso en ${fieldName("match_kind")}: no se aplicó.`);
    } else {
      for (const key of SEGMENTATION) {
        patch[key] = fields[key] ?? null;
        // Unless the owner talked about it, grouping stays the model's proposal and can be revised.
        if (asked) mark(key, sure);
        else delete fieldSource[key];
      }
    }
  }

  // "Unisex" as the gender already says it.
  if (patch.gender === "unisex" && current.also_unisex) patch.also_unisex = false;

  const written: Record<string, number> = {};
  for (const key of Object.keys(patch)) {
    const scored = key === "match_kind" ? "match" : legacyConfidenceKey(key);
    if (confidence[scored] !== undefined) written[scored] = confidence[scored];
  }

  return { patch: patch as Partial<DraftFields>, confidence: written, fieldSource, warnings };
}
