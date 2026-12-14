import sharp from "sharp";
import { z } from "zod";
import { RetouchError, type ProtectedRetouchProvider, type RetouchImage } from "./types";

/**
 * Gemini image editing through the Interactions API.
 *
 * Note: gemini-2.5-flash-image was shut down on 2026-10-02; the current image
 * models are gemini-nano-banana-2.1 and gemini-3.1-flash-lite-image (~$0.034 per
 * 1K image). The image API needs a Google AI Studio key with billing enabled;
 * a Gemini app subscription does not include it.
 */
const API = "https://generativelanguage.googleapis.com/v1beta";
const DETECT_TIMEOUT_MS = 55_000;
// A 2K edit usually takes 20-30 s but has passed 55 s. There is no automatic
// retry: a request that timed out can still be billed.
const IMAGE_TIMEOUT_MS = 120_000;
const ASPECT_RATIOS = ["1:1", "2:3", "3:2", "3:4", "4:3", "4:5", "5:4", "9:16", "16:9", "21:9"];

export const IRON_PROMPT = [
  "This is a documentary photo of a second-hand garment. Soften only the shadow of creases on plain fabric.",
  "Keep the exact framing, margins, gray background, silhouette, garment position and camera angle. Do not recenter or reshape the garment.",
  "Copy every logo, letter, print, embroidery, neck label, tag, seam, button and zipper unchanged. Never redraw or complete blurry or partial marks.",
  "Do NOT repair, hide or soften stains, holes, pilling, fading, tears, loose threads or other visible wear. Check the hems, cuffs and collar carefully.",
  "When a feature may be damage or a logo, leave the whole area untouched, wrinkles included.",
  "Return only the edited image.",
].join(" ");

/**
 * The prompt the protected ironing was validated with (iron lab, batches 2 and 3). The model's image is
 * only a guide for how much light each wrinkle adds, so the prompt stays short and conservative.
 */
export const PROTECTED_IRON_PROMPT = [
  "This is a documentary second-hand garment photo. Soften only wrinkle shadows on plain fabric.",
  "Preserve the exact background, framing, silhouette and colors.",
  "Preserve all logos, lettering, labels, stitching, texture, stains, holes, pilling, scuffs and wear.",
  "Never redraw prints or repair damage. Leave ambiguous marks untouched. Return only the edited image.",
].join(" ");

const PROTECT_PROMPT ="Locate every logo, print, embroidery, letter, label and tag, including tiny or blurry marks. Also locate every sign of wear: faint stains, discoloration, holes, snags, scuffs, fading, pilling, loose threads and cracked prints. Check the collar, cuffs and hems. Include ambiguous marks to preserve them. Return a box_2d [ymin, xmin, ymax, xmax] normalized from 0 to 1000 per area. Use an empty items array only if no protected feature is visible.";
const coordinate = z.number().int().min(0).max(1000);
const boxSchema = z.tuple([coordinate, coordinate, coordinate, coordinate])
  .refine(([y0, x0, y1, x1]) => y1 > y0 && x1 > x0);
const protectionSchema = z.object({ items: z.array(z.object({ box_2d: boxSchema })) });

/**
 * The REST response shape of the Interactions API is not pinned down in the docs
 * (the SDKs expose `output_image.data`; REST nests image blocks under `steps`).
 * Find the first image payload wherever it is instead of trusting one path.
 */
export function findImagePayload(node: unknown, depth = 0): { data: string; mime: string } | null {
  if (!node || typeof node !== "object" || depth > 8) return null;
  const obj = node as Record<string, unknown>;
  if (obj.thought === true || obj.type === "thought") return null;
  const looksLikeImage =
    typeof obj.data === "string" &&
    obj.data.length > 200 &&
    (obj.type === "image" || (typeof obj.mime_type === "string" && obj.mime_type.startsWith("image/")));
  if (looksLikeImage) return { data: obj.data as string, mime: typeof obj.mime_type === "string" ? obj.mime_type : "image/jpeg" };
  for (const value of Array.isArray(node) ? node : Object.values(obj)) {
    const found = findImagePayload(value, depth + 1);
    if (found) return found;
  }
  return null;
}

/** Ask for the input's own shape: any other one makes the model zoom or crop the garment. */
async function closestAspectRatio(bytes: Uint8Array) {
  const { width, height } = await sharp(bytes).metadata();
  const distance = (ratio: string) => {
    const [w, h] = ratio.split(":").map(Number);
    return Math.abs(Math.log((w / h) / (width / height)));
  };
  return ASPECT_RATIOS.reduce((best, ratio) => (distance(ratio) < distance(best) ? ratio : best));
}

export function geminiProvider(
  apiKey = process.env.GEMINI_API_KEY,
  model = process.env.GEMINI_IMAGE_MODEL || "gemini-nano-banana-2.1",
  fetchImpl: typeof fetch = fetch,
  prompt = IRON_PROMPT,
): ProtectedRetouchProvider {
  const request = async (path: string, body: object, timeoutMs: number, revision?: string): Promise<unknown> => {
    if (!apiKey) throw new RetouchError("GEMINI_API_KEY no está configurada", 501);
    const res = await fetchImpl(`${API}/${path}`, {
      method: "POST",
      headers: {
        "x-goog-api-key": apiKey,
        "Content-Type": "application/json",
        ...(revision ? { "Api-Revision": revision } : {}),
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) throw new RetouchError(`Gemini devolvió un error (${res.status})`, res.status);
    return res.json();
  };

  return {
    name: "gemini",
    async iron(input: RetouchImage): Promise<RetouchImage> {
      const json = await request("interactions", {
        model,
        store: false,
        input: [
          { type: "text", text: prompt },
          { type: "image", mime_type: input.mime, data: Buffer.from(input.bytes).toString("base64") },
        ],
        response_format: {
          type: "image",
          mime_type: "image/jpeg",
          aspect_ratio: await closestAspectRatio(input.bytes),
          image_size: "2K",
        },
      }, IMAGE_TIMEOUT_MS, "2026-05-20");
      const image = findImagePayload(json);
      if (!image) throw new RetouchError("Gemini no devolvió una imagen (¿bloqueada por seguridad?)", 502);
      return { bytes: new Uint8Array(Buffer.from(image.data, "base64")), mime: image.mime };
    },
    async protect(input) {
      const detector = process.env.GEMINI_IRON_DETECTOR_MODEL || "gemini-3.5-flash-lite";
      const json = await request(`models/${encodeURIComponent(detector)}:generateContent`, {
        contents: [{
          parts: [
            { inlineData: { mimeType: input.mime, data: Buffer.from(input.bytes).toString("base64") } },
            { text: PROTECT_PROMPT },
          ],
        }],
        generationConfig: {
          responseMimeType: "application/json",
          responseJsonSchema: {
            type: "object",
            properties: {
              items: {
                type: "array",
                items: {
                  type: "object",
                  properties: { box_2d: { type: "array", items: { type: "integer" }, minItems: 4, maxItems: 4 } },
                  required: ["box_2d"],
                },
              },
            },
            required: ["items"],
          },
          maxOutputTokens: 2000,
        },
      }, DETECT_TIMEOUT_MS);
      const output = z.object({
        candidates: z.array(z.object({
          finishReason: z.literal("STOP"),
          content: z.object({ parts: z.array(z.object({ text: z.string(), thought: z.boolean().optional() })) }),
        })).min(1),
      }).parse(json);
      const body = output.candidates[0].content.parts.filter((part) => !part.thought).map((part) => part.text).join("");
      const boxes = protectionSchema.safeParse(JSON.parse(body));
      if (!boxes.success) throw new RetouchError("No se pudieron verificar las zonas que hay que proteger", 502);
      return boxes.data.items.map((item) => item.box_2d);
    },
  };
}
