import { readFile } from "node:fs/promises";
import { join } from "node:path";
import OpenAI from "openai";
import { zodTextFormat } from "openai/helpers/zod";
import sharp from "sharp";
import { responseReasoning, visionModel } from "@/lib/openaiModels";
import { PhotoDescriptionSchema, type BatchManifest, type ManifestPhoto } from "@/lib/ingest/manifest";
import { sortForReview } from "@/lib/ingest/groupPhotos";
import type { BatchLayout } from "./report";
import { saveManifest } from "./workspace";

const prompt = `Describe una sola foto de ropa para asociarla con otras fotos de la misma prenda.
Usa español y términos consistentes. Indica la vista real. Si no es identificable, usa other.
En garmentType y mainColor usa una sola categoría o color básico cuando se pueda observar. Usa una cadena vacía si no se distingue.
brand solo si hay una marca visible. Copia literalmente en visibleText lo que se lee, incluso si es parcial.
En features incluye rasgos concretos que ayuden a identificar la unidad, por ejemplo parche, texto estampado, costura, corte, franjas, manchas o desgaste.
Ignora el fondo y evita inventar tallas, marcas, nombres de equipo o tecnologías. Usa arrays vacíos cuando falte evidencia.`;

export async function describeBatch(root: string, manifest: BatchManifest, layout: BatchLayout, limit: number) {
  if (!process.env.OPENAI_API_KEY) throw new Error("Falta OPENAI_API_KEY para la descripción con visión.");
  const model = visionModel();
  const client = new OpenAI({ maxRetries: 0, timeout: 75_000 });
  const cached = new Map<string, ManifestPhoto>();
  for (const photo of manifest.photos) {
    const previous = cached.get(photo.sha256);
    if (photo.describedWith && (!previous || photo.description)) cached.set(photo.sha256, photo);
  }
  let requests = 0;
  for (const photo of sortForReview(manifest.photos)) {
    if (photo.describedWith || photo.width === null) continue;
    const previous = cached.get(photo.sha256);
    if (previous) {
      photo.description = previous.description;
      photo.describedWith = previous.describedWith;
      photo.error = previous.error;
      continue;
    }
    const path = layout.locations.get(photo);
    if (!path || requests >= limit) continue;
    const input = await sharp(await readFile(join(root, path))).resize(1200, 1200, { fit: "inside", withoutEnlargement: true })
      .jpeg({ quality: 85 }).toBuffer();
    photo.describedWith = { model, at: new Date().toISOString() };
    photo.error = "Solicitud registrada. No quedó guardada una descripción.";
    await saveManifest(root, manifest);
    cached.set(photo.sha256, photo);
    requests++;
    try {
      const response = await client.responses.parse({
        model,
        ...responseReasoning(model, "none"),
        store: false,
        max_output_tokens: 900,
        input: [
          { role: "system", content: prompt },
          { role: "user", content: [{ type: "input_image", image_url: `data:image/jpeg;base64,${input.toString("base64")}`, detail: "high" }] },
        ],
        text: { format: zodTextFormat(PhotoDescriptionSchema.strict(), "photo_description") },
      });
      if (!response.output_parsed) throw new Error("La respuesta no incluyó una descripción válida.");
      photo.description = response.output_parsed;
      photo.error = null;
      delete photo.unassignedReason;
    } catch (cause) {
      photo.error = cause instanceof OpenAI.APIError
        ? `Falló la descripción (API ${cause.status ?? "sin respuesta"}).`
        : "El proveedor no entregó una descripción válida.";
      if (cause instanceof OpenAI.APIError && (cause.status === 401 || cause.status === 403 || cause.status === 429)) {
        await saveManifest(root, manifest);
        throw new Error(photo.error);
      }
    }
    await saveManifest(root, manifest);
    console.log(`${requests}/${limit} · ${photo.originalName} · ${photo.description ? "descrita" : "requiere revisión"}`);
  }
  await saveManifest(root, manifest);
  return requests;
}
