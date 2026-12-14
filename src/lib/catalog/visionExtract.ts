import type OpenAI from "openai";
import { z } from "zod";
import { chatSampling, visionModel } from "../openaiModels";
import { guardVisionFields } from "./aiGuards";
import {
  buildResponseSchema,
  parseExtraction,
  type CatalogProduct,
  type ExtractionContext,
  type ExtractionResult,
} from "./extract";
import type { CorrectionPair } from "./history";
import type { DraftFields, ShotRole } from "./schema";

/**
 * Turns product photos (presigned originals) into draft fields constrained to
 * the platform's closed taxonomy, with per-field confidence AND evidence so
 * the owner can audit what the model saw and where.
 *
 * Pure w.r.t. I/O except for the injected OpenAI client, like `extractDraft`,
 * so it runs from the API route and tests alike.
 */

export interface VisionImage {
  url: string;
  role: ShotRole | null;
}

export interface VisionExtractionInput {
  images: VisionImage[];
  /** Current form state so the model doesn't contradict what the owner already has. */
  current?: Partial<DraftFields>;
  hints?: string[];
  /** Up to 3 similar catalog products for few-shot prompting (from buildHistory). */
  examples?: CatalogProduct[];
  /** Up to 3 ai_raw→final correction pairs from published drafts (from buildHistory). */
  corrections?: CorrectionPair[];
}

/**
 * Draft field keys the vision model reports confidence + evidence for. Photos
 * can't see prices or fine condition: those keys stay in the schema, but
 * `guardVisionFields` never lets them through.
 */
export const VISION_FIELD_KEYS = [
  "name",
  "brand",
  "subcategory_id",
  "size",
  "gender",
  "fit",
  "fits_like_min",
  "fits_like_max",
  "metadata",
  "tags",
  "condition_score",
  "price",
  "compare_at_price",
  "stock",
  "defects",
  "also_unisex",
] as const;
export type VisionFieldKey = (typeof VISION_FIELD_KEYS)[number];

// ---------------------------------------------------------------------------
// Structured output schema (extends the voice one with per-field confidence + evidence)
// ---------------------------------------------------------------------------

const str = { type: "string" };

const obj = (properties: Record<string, unknown>) => ({
  type: "object",
  additionalProperties: false,
  properties,
  required: Object.keys(properties),
});

/**
 * Same fields as `buildResponseSchema` but the `confidence` object covers the
 * actual vision-relevant draft keys, a new `evidence` object pairs each key
 * with a short phrase explaining where the model saw it, and `size_label_text`
 * carries the literal label text that has to back any size.
 */
export function buildVisionResponseSchema(ctx: ExtractionContext) {
  const base = buildResponseSchema(ctx) as unknown as {
    name: string;
    strict: boolean;
    schema: { properties: Record<string, unknown>; required: string[] };
  };

  return {
    name: "product_draft_vision",
    strict: true,
    schema: {
      type: "object",
      additionalProperties: false,
      properties: {
        ...base.schema.properties,
        confidence: obj(Object.fromEntries(VISION_FIELD_KEYS.map((k) => [k, { type: "number" }]))),
        evidence: obj(Object.fromEntries(VISION_FIELD_KEYS.map((k) => [k, { anyOf: [str, { type: "null" }] }]))),
        size_label_text: { anyOf: [str, { type: "null" }] },
      },
      required: [...base.schema.required, "evidence", "size_label_text"],
    },
  };
}

/**
 * `category_id` is derived, never seen: the form's category picker sets it
 * together with `subcategory_id`. Mirror that here, with the subcategory's
 * confidence, so autofilling one never leaves the required other one empty.
 */
export function withDerivedCategory(
  fields: Partial<DraftFields>,
  confidence: Record<string, number>,
  ctx: Pick<ExtractionContext, "taxonomy">,
): { fields: Partial<DraftFields>; confidence: Record<string, number> } {
  const subcategoryId = fields.subcategory_id;
  const parent = subcategoryId ? ctx.taxonomy.find((c) => c.children.some((s) => s.id === subcategoryId)) : undefined;
  if (!parent) return { fields, confidence };
  return {
    fields: { ...fields, category_id: parent.id },
    confidence: { ...confidence, category_id: confidence.subcategory_id ?? 0 },
  };
}

// ---------------------------------------------------------------------------
// Prompts
// ---------------------------------------------------------------------------

const ROLE_LABEL: Record<ShotRole, string> = {
  front: "frente",
  back: "espalda",
  label: "etiqueta",
  detail: "detalle",
  defect: "defecto",
  extra: "otra",
};

export function buildVisionSystemPrompt(
  ctx: ExtractionContext,
  opts: { examples?: CatalogProduct[]; corrections?: CorrectionPair[] } = {},
): string {
  const taxonomy = ctx.taxonomy
    .map((c) => `- ${c.name}\n${c.children.map((s) => `  - ${s.name} → subcategory_id "${s.id}"`).join("\n")}`)
    .join("\n");

  const catalog = ctx.catalog.length
    ? ctx.catalog
        .map((p) => {
          const variants = p.variants
            .map(
              (v) =>
                `    - ${v.ref} | talla ${v.size ?? "?"} | ${v.gender ?? "?"} | fit ${v.fit ?? "?"} | color ${v.color ?? "?"}` +
                (Object.keys(v.metadata).length ? ` | ${JSON.stringify(v.metadata)}` : ""),
            )
            .join("\n");
          return `- ${p.ref} | "${p.name}" | ${p.brand ?? "sin marca"} | subcat ${p.subcategory_id ?? "?"}\n${variants}`;
        })
        .join("\n")
    : "(catálogo vacío)";

  return `Eres el catalogador visual de "Sale Enzo", tienda de ropa deportiva de segunda mano (Perú, precios en soles).
Conviertes las FOTOS de una prenda en un registro con valores CERRADOS.

# Reglas duras
- Solo usa valores de los enums del esquema. Nunca inventes categorías, marcas, tallas ni ids.
- Si un dato NO se ve con claridad en las fotos, devuélvelo null. No rellenes por intuición.
- "confidence" (0–1) por campo: < 0.6 cuando lo dedujiste de algo ambiguo o parcialmente visible.
- "evidence" por campo: frase corta en español que diga en qué foto lo viste (ej: "etiqueta: talla M", "frente: logo Nike"). Si el campo es null, evidence = null.
- Si se entrega "Estado actual del formulario", conserva sus valores salvo que las fotos los contradigan claramente.

# Taxonomía (elige subcategory_id SOLO de esta lista)
${taxonomy}

# Marcas
Elige "brand" de la lista del enum, normalizando mayúsculas ("Under armour" → "Under Armour", "UA" → "Under Armour", "TNF" → "The North Face").
Si la marca no existe en la lista: brand = null y brand_unlisted = nombre tal cual.

# Tallas y fit
- size: SOLO del texto de la etiqueta cosida (foto "etiqueta"; si no hay, la foto "detalle" que muestre la etiqueta). Copia el fragmento exacto de la talla en size_label_text (ej: "SIZE M", "TALLA L", "L/G").
  - Una etiqueta trae muchos códigos juntos. La talla es SOLO la que va junto a SIZE / TALLA / TAILLE / TAMANHO / SZ o la letra de talla aislada (XS, S, M, L, XL, XXL, XXXL; abreviaturas: SM=S, MD=M, LG=L, P=S, G=L, GG=XL; una etiqueta "MD/M/M" repite la misma talla M en varios idiomas: size = "M"). NO son talla: RN/CA/PA, números de estilo o lote, fechas, composición (%), país, lavado, medidas ("W32 L30", "32x30", "EU 48", "US 10", cm, pulgadas).
  - Etiquetas Nike (Dri-FIT) y Under Armour: la talla es una letra suelta, a veces dentro de un círculo o caja, normalmente al pie de la etiqueta y debajo del bloque "MADE IN / FABRIQUÉ"; suele repetirse con equivalentes (ej. "L" y luego "G" = grande, "M"/"M", "MD/M/M"). Cuenta como talla aunque no diga "SIZE". Distingue la letra por su forma: S = curva doble, M = dos picos, L = una barra vertical con base horizontal, XL = X seguida de L; no confundas la letra con un logo, un número de lote o una flecha. Puede estar pequeña o en bajo contraste: si la letra se distingue por su forma, léela; si de verdad no se distingue, null.
  - En pantalones, "W32 L30" son cintura y largo (L = largo, no Large): sin letra de talla clara, size = null.
  - Si hay dos tallas distintas, o dudas entre dos, o el texto está borroso/cortado: size = null y size_label_text = null. Es mejor vacío que equivocado: el dueño la completa.
  - Nunca deduzcas la talla por la forma o el tamaño de la prenda.
- Español de Perú: di "polo" (nunca "polera"), "casaca", "short", "zapatillas".
- brand y estilo: de las fotos de frente (front) y detalle (detail).
- fit: solo si el corte es inequívoco en la foto o la etiqueta lo dice; si no, null.
- fits_like_min/max: solo si se ve escrito; si no, null.

# Género
female o male solo si la etiqueta o el corte lo muestran sin duda; "unisex" solo si la etiqueta lo dice. Si hay duda: null. also_unisex true solo si se ve claramente que sirve para ambos.

# Estado y precio
- NO infieras price, compare_at_price ni condition_score: los decide el dueño y el sistema los descarta. Devuélvelos null.
- stock: null salvo que se vea claramente más de una unidad.
- defects: de las fotos de defecto (defect) y del desgaste visible en las demás. type, zone (en español: "manga", "cuello", "espalda"…), severity (minimal/mild/noticeable), note breve.

# Metadata (claves cerradas, valores cortos en su forma canónica)
team, university, league, player, number, technology, edition, collection, sport, use (deporte | salir), material.
Ej: "Chicago Bulls DURANT 35" visible → team "Chicago Bulls", player "Kevin Durant", number "35", league "NBA", sport "basketball".
technology es SOLO la tecnología propia de la marca (Dri-FIT = Nike, HeatGear/ColdGear = Under Armour). Solo si el logo o la etiqueta la muestran.
Solo metadata que las fotos respalden; lo demás null.

# name y tags
- name: nombre comercial limpio en español, con marca y modelo/equipo y color principal, sin talla ni defectos ni precio.
- tags: 3–5 tags cortos en minúscula, útiles para buscar (deporte, equipo, tecnología, estilo). Sin repetir la marca.

# Segmentación
- Las fotos no bastan para agrupar en el catálogo. Elige match_kind "new_product", target_product_ref y target_variant_ref null, y match_reason "Análisis visual de las fotos", salvo que reconozcas SIN NINGUNA DUDA un producto existente del catálogo por su diseño.

# Catálogo existente (refs p:/v: = publicados, dp:/dv: = borradores sin publicar)
${catalog}${historySection(opts)}`;
}

/** Few-shot learning section: similar pieces + owner corrections, only when provided. */
function historySection(opts: { examples?: CatalogProduct[]; corrections?: CorrectionPair[] }): string {
  const examples = opts.examples ?? [];
  const corrections = opts.corrections ?? [];
  if (examples.length === 0 && corrections.length === 0) return "";

  const lines = ["", "# Aprendizaje de capturas anteriores"];

  if (examples.length > 0) {
    lines.push(
      "## Ejemplos similares (referencia de estilo y atributos; NO los copies ciegamente)",
      // Size, gender, fit and material belong to each physical piece: not shown.
      ...examples.map((p) => {
        const attrs = (p.variants ?? [])
          .map((v) => {
            const metadata = Object.entries(v.metadata ?? {}).filter(([key]) => key !== "material");
            return [
              v.tags?.length ? `tags ${v.tags.join(", ")}` : null,
              metadata.length ? JSON.stringify(Object.fromEntries(metadata)) : null,
            ]
              .filter(Boolean)
              .join(" | ");
          })
          .filter(Boolean);
        return [
          `- "${p.name}" | ${p.brand ?? "sin marca"} | subcat ${p.subcategory_id ?? "?"}`,
          ...[...new Set(attrs)].map((a) => `    - ${a}`),
        ].join("\n");
      }),
    );
  }

  if (corrections.length > 0) {
    lines.push(
      "## Correcciones de dueños en capturas pasadas (respeta estas preferencias)",
      ...corrections.map((c) => {
        const raw = (c.ai_raw ?? {}) as Record<string, unknown>;
        const rawStable: Record<string, unknown> = {};
        for (const key of Object.keys(c.final)) {
          if (key in raw) rawStable[key] = raw[key];
        }
        return `- "${c.name}": la IA propuso ${JSON.stringify(rawStable)} y el dueño lo dejó en ${JSON.stringify(c.final)}.`;
      }),
    );
  }

  return lines.join("\n");
}

export function buildVisionUserMessage(
  input: VisionExtractionInput,
): OpenAI.Chat.Completions.ChatCompletionContentPart[] {
  const lines = input.images.map(
    (img, i) =>
      `- Foto ${i + 1}: ${img.role ? ROLE_LABEL[img.role] : "sin asignar"}${img.role === "label" ? " (etiqueta de talla: lee aquí la talla)" : img.role === "detail" ? " (puede mostrar la etiqueta)" : ""}.`,
  );
  const hints = input.hints?.length ? `\nIndicaciones del dueño: ${input.hints.join(", ")}.` : "";
  const hasCurrent =
    input.current && Object.values(input.current).some((v) => v !== null && v !== undefined && !(Array.isArray(v) && v.length === 0));
  const current = hasCurrent
    ? `\n\nEstado actual del formulario (consérvalo salvo que las fotos lo contradigan claramente):\n${JSON.stringify(input.current)}`
    : "";

  return [
    { type: "text", text: `Analiza estas fotos de la prenda y devuelve el registro.\n\n${lines.join("\n")}${hints}${current}` },
    ...input.images.map<OpenAI.Chat.Completions.ChatCompletionContentPart>((img) => ({
      type: "image_url",
      image_url: { url: img.url, detail: img.role === "label" || img.role === "detail" || img.role === "front" ? "high" : "auto" },
    })),
  ];
}

// ---------------------------------------------------------------------------
// Parsing & call
// ---------------------------------------------------------------------------

/** Evidence values can be null when the field is null; normalize them to "". */
const EvidenceSchema = z.record(z.string(), z.string().nullable());

export async function extractFromPhotos(
  openai: OpenAI,
  ctx: ExtractionContext,
  input: VisionExtractionInput,
  model = visionModel(),
): Promise<ExtractionResult & { evidence: Record<string, string> }> {
  const response = await openai.chat.completions.create({
    model,
    ...chatSampling(model, 0, "low"),
    response_format: { type: "json_schema", json_schema: buildVisionResponseSchema(ctx) },
    messages: [
      {
        role: "system",
        content: buildVisionSystemPrompt(ctx, { examples: input.examples, corrections: input.corrections }),
      },
      { role: "user", content: buildVisionUserMessage(input) },
    ],
  });

  const message = response.choices[0]?.message;
  if (message?.refusal) throw new Error(`Extraction refused: ${message.refusal}`);
  if (!message?.content) throw new Error("Extraction returned no content");

  const json = JSON.parse(message.content) as Record<string, unknown>;
  const evidenceParsed = EvidenceSchema.parse(json.evidence);
  const result = parseExtraction(json, ctx);
  const guarded = guardVisionFields({
    fields: result.fields,
    confidence: result.confidence,
    sizeLabelText: typeof json.size_label_text === "string" ? json.size_label_text : null,
    hasLabelPhoto: input.images.some((img) => img.role === "label" || img.role === "detail"),
    current: input.current,
  });

  const evidence: Record<string, string> = {};
  for (const key of VISION_FIELD_KEYS) evidence[key] = evidenceParsed[key]?.trim() ?? "";

  return {
    ...result,
    fields: guarded.fields,
    confidence: guarded.confidence,
    warnings: [...result.warnings, ...guarded.warnings],
    evidence,
  };
}

export interface SizeConsensus {
  /** Set only when every read returned the same size. */
  size: DraftFields["size"];
  /** Per read: what it returned, with its cited evidence, so doubtful cases can be audited. */
  reads: Array<{ size: DraftFields["size"]; evidence: string; confidence?: number }>;
  status: "agreed" | "empty" | "doubtful";
}

/**
 * Reads the size several times and keeps it only if every read agrees: the model is
 * not fully stable on tricky labels, and a wrong size is worse than an empty one.
 * "doubtful" = some reads returned a size and others didn't or disagreed.
 */
export async function extractSizeConsensus(
  openai: OpenAI,
  ctx: ExtractionContext,
  input: VisionExtractionInput,
  opts: { reads?: number; minConfidence?: number; model?: string } = {},
): Promise<SizeConsensus> {
  const runs = await Promise.all(
    Array.from({ length: opts.reads ?? 2 }, () => extractFromPhotos(openai, ctx, input, opts.model)),
  );
  const reads = runs.map((r) => ({ size: r.fields.size ?? null, evidence: r.evidence.size ?? "", confidence: r.confidence.size ?? 0 }));
  const sizes = new Set(reads.map((r) => r.size));
  if (sizes.size === 1) {
    const [only] = [...sizes];
    // Every read must also be sure of it (>= minConfidence, 0.9 by default).
    const sure = reads.every((r) => r.confidence >= (opts.minConfidence ?? 0.9));
    if (only && sure) return { size: only, reads, status: "agreed" };
    return { size: null, reads, status: only ? "doubtful" : "empty" };
  }
  return { size: null, reads, status: "doubtful" };
}