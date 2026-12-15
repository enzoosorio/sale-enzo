import sharp from "sharp";
import type OpenAI from "openai";
import { chatSampling, sizeModel, visionModel } from "../openaiModels";
import { parseSizeLabel } from "./aiGuards";
import type { Size } from "./schema";
import type { ExtractionContext } from "./extract";
import { extractSizeConsensus, type SizeConsensus, type VisionImage } from "./visionExtract";

/**
 * Second pass for size labels the first read left empty. A garment's neck label
 * (Dri-FIT, HeatGear…) prints the size as one tiny letter that a downscaled full
 * photo turns into noise. We tile the detail photo into overlapping, enlarged,
 * contrast-stretched crops so each letter gets many more pixels. The label can sit
 * anywhere in the photo, so the tiles cover all of it instead of guessing a corner.
 */
const GRID = { cols: 2, rows: 3, overlap: 0.25, tileWidth: 1280 };

export async function zoomTiles(source: Uint8Array): Promise<Buffer[]> {
  // Bake the EXIF rotation in first: metadata() reports the unrotated size.
  const base = sharp(await sharp(source).rotate().toBuffer());
  const { width = 0, height = 0 } = await base.metadata();
  if (!width || !height) return [];
  const tileW = Math.round(width / (GRID.cols - (GRID.cols - 1) * GRID.overlap));
  const tileH = Math.round(height / (GRID.rows - (GRID.rows - 1) * GRID.overlap));
  const stepX = GRID.cols > 1 ? Math.round((width - tileW) / (GRID.cols - 1)) : 0;
  const stepY = GRID.rows > 1 ? Math.round((height - tileH) / (GRID.rows - 1)) : 0;

  const tiles: Buffer[] = [];
  for (let r = 0; r < GRID.rows; r++) {
    for (let c = 0; c < GRID.cols; c++) {
      tiles.push(
        await base
          .clone()
          .extract({ left: Math.min(c * stepX, width - tileW), top: Math.min(r * stepY, height - tileH), width: tileW, height: tileH })
          .resize({ width: GRID.tileWidth })
          .normalise()
          .sharpen()
          .jpeg({ quality: 88 })
          .toBuffer(),
      );
    }
  }
  return tiles;
}

/** Normalised box (0-1) of the neck/size label inside the photo. */
export interface LabelBox { x0: number; y0: number; x1: number; y1: number }

/** Asks the model WHERE the sewn/printed label is; cheap (low detail, a few tokens back). */
export async function locateLabel(openai: OpenAI, imageUrl: string, model?: string): Promise<LabelBox | null> {
  const response = await openai.chat.completions.create({
    model: model ?? visionModel(),
    ...chatSampling(model ?? visionModel(), 0, "low"),
    response_format: {
      type: "json_schema",
      json_schema: {
        name: "label_box",
        strict: true,
        schema: {
          type: "object",
          additionalProperties: false,
          required: ["found", "x0", "y0", "x1", "y1"],
          properties: {
            found: { type: "boolean" },
            x0: { type: "number" }, y0: { type: "number" }, x1: { type: "number" }, y1: { type: "number" },
          },
        },
      },
    },
    messages: [
      {
        role: "user",
        content: [
          {
            type: "text",
            text: "Esta es una foto de detalle de una prenda. Localiza la etiqueta interior del cuello (tela o estampado con logo de marca, textos tipo MADE IN / FABRIQUÉ, y una letra de talla). Devuelve su caja como fracciones 0-1 del ancho/alto de la foto (x0,y0 = esquina superior izquierda; x1,y1 = inferior derecha), incluyendo TODA la etiqueta con su borde inferior. found=false si no hay etiqueta visible.",
          },
          { type: "image_url", image_url: { url: imageUrl, detail: "low" } },
        ],
      },
    ],
  });
  const raw = response.choices[0]?.message?.content;
  if (!raw) return null;
  const box = JSON.parse(raw) as LabelBox & { found: boolean };
  const ok = box.found && box.x1 - box.x0 > 0.03 && box.y1 - box.y0 > 0.03 && box.x0 >= 0 && box.y0 >= 0 && box.x1 <= 1 && box.y1 <= 1;
  return ok ? box : null;
}

/** Tight crop around the label (with padding), enlarged and contrast-stretched. */
export async function cropLabel(source: Uint8Array, box: LabelBox, padding = 0.25): Promise<Buffer> {
  const base = sharp(await sharp(source).rotate().toBuffer());
  const { width = 0, height = 0 } = await base.metadata();
  const w = (box.x1 - box.x0) * width;
  const h = (box.y1 - box.y0) * height;
  const left = Math.max(0, Math.round(box.x0 * width - w * padding));
  const top = Math.max(0, Math.round(box.y0 * height - h * padding));
  const right = Math.min(width, Math.round(box.x1 * width + w * padding));
  const bottom = Math.min(height, Math.round(box.y1 * height + h * padding));
  return base
    .extract({ left, top, width: right - left, height: bottom - top })
    .resize({ width: 1400, height: 1400, fit: "inside" })
    .normalise()
    .sharpen()
    .jpeg({ quality: 90 })
    .toBuffer();
}

const asDataUrl = (jpeg: Buffer) => `data:image/jpeg;base64,${jpeg.toString("base64")}`;

const SIZE_SYSTEM_PROMPT = `Lees la TALLA de una prenda a partir de una imagen ampliada de su etiqueta interior.
La talla es una letra o código corto de la lista: XS, S, M, L, XL, XXL, XXXL.
- En etiquetas Nike (Dri-FIT) y Under Armour la talla es una letra suelta, a veces dentro de un círculo o caja, normalmente al pie de la etiqueta, debajo del bloque "MADE IN / FABRIQUÉ"; suele repetirse con equivalentes en otros idiomas (por ejemplo "L" y luego "G"/"G", donde G = grande = L; "MD/M/M" = M; "S/P" = S).
- Distingue la letra por su forma: S = curva doble, M = dos picos, L = barra vertical con base horizontal, XL = X seguida de L. No la confundas con un logo, número de lote, fecha, medida ("W32 L30", cm, EU/US 10) ni código.
- La letra puede estar pequeña, rotada o de bajo contraste: si se distingue por su forma, léela.
- Si de verdad no se distingue, o hay dos tallas distintas en conflicto, responde size = null. No deduzcas la talla por el tamaño de la prenda ni la adivines.
- label_text: copia literal de lo que lees como talla ("L", "L / G / G"). confidence 0-1: tu certeza real de la letra.`;

const SIZE_SCHEMA = {
  name: "size_read",
  strict: true,
  schema: {
    type: "object",
    additionalProperties: false,
    required: ["size", "label_text", "confidence", "evidence"],
    properties: {
      size: { anyOf: [{ type: "string", enum: ["XS", "S", "M", "L", "XL", "XXL", "XXXL"] }, { type: "null" }] },
      label_text: { anyOf: [{ type: "string" }, { type: "null" }] },
      confidence: { type: "number" },
      evidence: { type: "string" },
    },
  },
} as const;

async function readSizeOnce(openai: OpenAI, images: string[], model: string) {
  const response = await openai.chat.completions.create({
    model,
    ...chatSampling(model, 0, "low"),
    response_format: { type: "json_schema", json_schema: SIZE_SCHEMA },
    messages: [
      { role: "system", content: SIZE_SYSTEM_PROMPT },
      {
        role: "user",
        content: [
          { type: "text", text: images.length > 1 ? "Recortes ampliados y solapados de la foto de detalle (de arriba a abajo, izquierda a derecha). Lee la talla." : "Recorte ampliado de la etiqueta. Lee la talla." },
          ...images.map((url) => ({ type: "image_url" as const, image_url: { url, detail: "high" as const } })),
        ],
      },
    ],
  });
  const raw = response.choices[0]?.message?.content;
  if (!raw) return { size: null, evidence: "", confidence: 0 };
  const json = JSON.parse(raw) as { size: Size | null; label_text: string | null; confidence: number; evidence: string };
  // Same proof rule as everywhere else: the size must match the literal text it claims to have read.
  const proven = json.size && parseSizeLabel(json.label_text) === json.size ? json.size : null;
  return { size: proven, evidence: json.evidence ?? "", confidence: proven ? json.confidence : 0 };
}

/**
 * Reads the size from an enlarged crop of the label (or, failing to locate it, tiles of
 * the whole photo). `detailBytes` is the original of the detail/label shot.
 */
export async function extractSizeFromZoom(
  openai: OpenAI,
  detailBytes: Uint8Array,
  opts: { reads?: number; minConfidence?: number; model?: string; tight?: boolean } = {},
): Promise<SizeConsensus> {
  const model = opts.model ?? sizeModel();
  const box = await locateLabel(openai, asDataUrl(await sharp(detailBytes).rotate().resize({ width: 1024, withoutEnlargement: true }).jpeg().toBuffer()), model);
  const crops = box ? [await cropLabel(detailBytes, box)] : await zoomTiles(detailBytes);
  const images = crops.map(asDataUrl);
  const reads = await Promise.all(Array.from({ length: opts.reads ?? 2 }, () => readSizeOnce(openai, images, model)));
  const min = opts.minConfidence ?? 0.9;
  const first = reads[0]?.size ?? null;
  const agreed = first !== null && reads.every((r) => r.size === first && r.confidence >= min);
  return { size: agreed ? first : null, reads, status: agreed ? "agreed" : reads.every((r) => !r.size) ? "empty" : "doubtful" };
}
/**
 * Full size pipeline for one draft: two full-photo reads that must agree (cheap model); if
 * that leaves the size empty, a zoomed pass on the label with the stronger size model.
 * Returns only a size both passes' rules accept (>= 0.9 confidence, reads agree, text proves it).
 */
export async function extractSize(
  openai: OpenAI,
  ctx: ExtractionContext,
  photos: VisionImage[],
  loadDetail: () => Promise<Uint8Array | null>,
): Promise<SizeConsensus & { via: "full" | "zoom" }> {
  const full = await extractSizeConsensus(openai, ctx, { images: photos });
  if (full.size) return { ...full, via: "full" };
  const detail = await loadDetail();
  if (!detail) return { ...full, via: "full" };
  const zoom = await extractSizeFromZoom(openai, detail);
  if (zoom.size) return { ...zoom, via: "zoom" };
  return { ...full, reads: [...full.reads, ...zoom.reads], via: "full" };
}