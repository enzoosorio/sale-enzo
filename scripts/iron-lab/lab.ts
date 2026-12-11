import { createHash, randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import sharp from "sharp";
import { z } from "zod";
import { geminiProvider } from "../../src/lib/retouch/gemini";
import { applyProtectedIron, boxesInCutout, extractIronGuide, prepareIronInput } from "../../src/lib/retouch/protectedIron";
import type { ProtectedRetouchProvider } from "../../src/lib/retouch/types";
import { prepareEvaluationIronInput } from "../photo-evaluation";
import {
  cohortSchema, getVersion, HOLDOUT_TARGET, MAX_BATCH_SIZE, modeSchema, spentMicros, verdictSchema,
  type Mode, type Run, type Store, type Version,
} from "./store";

export const MAX_UPLOAD_BYTES = 24 * 1024 * 1024;
const MAX_INPUT_PIXELS = 40_000_000;
const assetIdSchema = z.string().regex(/^[a-f0-9]{64}$/);
const assetNameSchema = /^(?:[a-f0-9]{64}\.(?:original|cutout)|[a-f0-9-]{36}\.result)\.webp$/;

const batchRequest = z.object({
  photoIds: z.array(assetIdSchema).min(1).max(MAX_BATCH_SIZE).refine((ids) => new Set(ids).size === ids.length),
  cohort: cohortSchema,
  mode: modeSchema,
  prompt: z.string().trim().max(8000).optional(),
});

export interface Billing {
  live: boolean;
  budgetMicros: number;
  imageMicros: number;
  detectionMicros: number;
}

export class LabError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

function cost(mode: Mode, count: number, billing: Billing) {
  const perPhoto = billing.imageMicros + (mode === "protected" ? billing.detectionMicros : 0);
  return billing.live ? count * perPhoto : 0;
}

async function normalize(bytes: Uint8Array, cutout: boolean) {
  const source = sharp(bytes, { limitInputPixels: MAX_INPUT_PIXELS });
  try {
    const { hasAlpha, width, height, orientation } = await source.metadata();
    if (cutout && (!hasAlpha || (orientation && orientation !== 1) || Math.max(width, height) > 4096)) {
      throw new LabError("Usa un recorte horizontal o vertical con transparencia, ya orientado, de hasta 4096 px por lado.");
    }
    return await source.rotate()
      .resize({ width: 4096, height: 4096, fit: "inside", withoutEnlargement: true })
      .webp({ lossless: true })
      .toBuffer();
  } catch (error) {
    if (error instanceof LabError) throw error;
    throw new LabError("No se pudo abrir esta foto. Elige un JPEG, PNG o WebP de hasta 40 megapíxeles.");
  }
}

function createProvider(version: Version, live: boolean): ProtectedRetouchProvider {
  if (live) return geminiProvider(undefined, undefined, undefined, version.prompt);
  return {
    name: "gemini",
    async iron(input) {
      const brightness = { current: 1.13, revised: 1.06, protected: 1.08 }[version.mode];
      const bytes = await sharp(input.bytes).modulate({ brightness }).jpeg({ quality: 96 }).toBuffer();
      return { bytes, mime: "image/jpeg" };
    },
    async protect() {
      return [[170, 300, 340, 700]];
    },
  };
}

/** `keep` is a path prefix for what Gemini returned, so the compositor can be retuned without paying again. */
async function renderRun(bytes: Buffer, run: Run, version: Version, provider: ProtectedRetouchProvider, keep: string) {
  if (run.source === "original") {
    const original = await prepareEvaluationIronInput(bytes);
    const edited = await provider.iron({ bytes: original, mime: "image/jpeg" });
    return sharp(edited.bytes, { limitInputPixels: 4096 ** 2 }).webp({ quality: 94 }).toBuffer();
  }

  const input = await prepareIronInput(bytes);
  const boxes = version.mode === "protected" ? await provider.protect(input) : null;
  if (boxes) await writeFile(`${keep}.boxes.json`, JSON.stringify(boxes));
  const edited = await provider.iron(input);
  await writeFile(`${keep}.guide.jpg`, edited.bytes);
  const aligned = await extractIronGuide(edited.bytes, input);
  if (!boxes) return sharp(aligned).webp({ lossless: true }).toBuffer();

  const image = await applyProtectedIron(bytes, aligned, boxesInCutout(boxes, input));
  return sharp(image.pixels, { raw: { width: image.width, height: image.height, channels: 4 } })
    .webp({ lossless: true }).toBuffer();
}

export function createLab(store: Store, billing: Billing) {
  function assetPath(name: string) {
    if (!assetNameSchema.test(name)) throw new LabError("Imagen inexistente.", 404);
    return join(store.directory, name);
  }

  function snapshot() {
    const state = store.read();
    return {
      ...state,
      billing: { ...billing, estimatedMicros: spentMicros(state) },
      config: { currentPrompt: getVersion("current").prompt, revisedPrompt: getVersion("revised").prompt, holdoutTarget: HOLDOUT_TARGET },
    };
  }

  async function addPhoto(bytes: Buffer, filename: string, cohortInput: unknown) {
    const cohort = cohortSchema.parse(cohortInput);
    const image = await normalize(bytes, false);
    const id = createHash("sha256").update(image).digest("hex");
    return store.change(async (state) => {
      const existing = state.photos.find((photo) => photo.id === id);
      if (existing) {
        if (existing.cohort !== cohort) throw new LabError("La foto ya existe en el otro grupo.", 409);
        return existing;
      }
      await writeFile(assetPath(`${id}.original.webp`), image);
      const photo = { id, name: filename.replace(/[\u0000-\u001f\u007f]/g, "").slice(0, 180) || "Foto", cohort, hasCutout: false };
      state.photos.push(photo);
      return photo;
    });
  }

  async function addCutout(id: string, bytes: Buffer) {
    assetIdSchema.parse(id);
    const cutout = await normalize(bytes, true);
    await store.change(async (state) => {
      const photo = state.photos.find((candidate) => candidate.id === id);
      if (!photo) throw new LabError("Foto inexistente.", 404);
      const usedCutout = state.batches.some((batch) => batch.runs.some((run) => run.photoId === id && run.source === "cutout"));
      if (usedCutout) throw new LabError("El recorte ya se usó como referencia en una tanda.", 409);
      await writeFile(assetPath(`${id}.cutout.webp`), cutout);
      photo.hasCutout = true;
    });
  }

  async function runPhoto(batchId: string, run: Run, version: Version, name: string) {
    const started = performance.now();
    let error: string | undefined;
    try {
      if (!billing.live && /^falla(?:[ ._-]|$)/i.test(name)) throw new Error("Falla simulada.");
      const bytes = await readFile(assetPath(`${run.photoId}.${run.source}.webp`));
      const result = await renderRun(bytes, run, version, createProvider(version, billing.live), join(store.directory, run.id));
      await writeFile(assetPath(`${run.id}.result.webp`), result);
    } catch (failure) {
      error = failure instanceof Error ? failure.message : "Falló el planchado.";
    }
    await store.change((state) => {
      const saved = state.batches.find((batch) => batch.id === batchId)?.runs.find((item) => item.id === run.id);
      if (!saved) throw new Error("El resultado perdió su tanda reservada.");
      Object.assign(saved, { status: error ? "failed" : "ready", error, durationMs: Math.round(performance.now() - started) });
    });
  }

  async function startBatch(input: unknown) {
    const request = batchRequest.parse(input);
    const reserved = await store.change((state) => {
      const previous = state.batches.at(-1);
      if (previous?.runs.some((run) => run.status === "running" || (run.status === "ready" && !run.verdict))) {
        throw new LabError("Termina de revisar la última tanda antes de iniciar otra.", 409);
      }
      const photos = request.photoIds.map((id) => {
        const photo = state.photos.find((candidate) => candidate.id === id && candidate.cohort === request.cohort);
        if (!photo) throw new LabError("Todas las fotos deben pertenecer al grupo elegido.");
        return photo;
      });
      const version = request.cohort === "holdout"
        ? state.versions.find((item) => item.id === state.candidateId)
        : getVersion(request.mode, request.prompt);
      if (!version) throw new LabError("Elige el método y prompt candidatos antes de usar las fotos de validación.", 409);
      if (version.mode === "protected" && photos.some((photo) => !photo.hasCutout)) {
        throw new LabError("Adjunta el recorte transparente de cada foto antes de usar el modo protegido.");
      }
      const estimatedMicros = cost(version.mode, photos.length, billing);
      if (spentMicros(state) + estimatedMicros > billing.budgetMicros) {
        throw new LabError("La tanda excede el presupuesto estimado configurado.", 409);
      }
      if (!state.versions.some((item) => item.id === version.id)) state.versions.push(version);
      const runs = photos.map((photo): Run => ({
        id: randomUUID(), photoId: photo.id, status: "running", source: photo.hasCutout ? "cutout" : "original",
      }));
      for (const run of runs) {
        const completed = state.batches.some((batch) => batch.versionId === version.id && batch.runs.some(
          (old) => old.photoId === run.photoId && old.source === run.source && old.status === "ready",
        ));
        if (completed) throw new LabError("Una foto seleccionada ya tiene un resultado con esta versión y referencia.", 409);
      }
      const batch = { id: randomUUID(), versionId: version.id, cohort: request.cohort, createdAt: new Date().toISOString(), estimatedMicros, runs };
      state.batches.push(batch);
      return { batch, photos, version };
    });
    const { batch, photos, version } = reserved;
    void Promise.allSettled(batch.runs.map((run, index) => runPhoto(batch.id, run, version, photos[index].name)))
      .then((results) => results.filter((result) => result.status === "rejected").forEach((result) => console.error(result.reason)));
    return batch;
  }

  async function review(input: unknown) {
    const { runId, verdict } = z.object({ runId: z.uuid(), verdict: verdictSchema }).parse(input);
    await store.change((state) => {
      const run = state.batches.flatMap((batch) => batch.runs).find((item) => item.id === runId);
      if (run?.status !== "ready") throw new LabError("Este resultado todavía no se puede revisar.", 409);
      run.verdict = verdict;
    });
  }

  async function chooseCandidate(input: unknown) {
    const { versionId } = z.object({ versionId: assetIdSchema }).parse(input);
    await store.change((state) => {
      if (state.batches.some((batch) => batch.cohort === "holdout")) {
        throw new LabError("La versión quedó fijada al empezar la validación.", 409);
      }
      if (!state.batches.some((batch) => batch.versionId === versionId && batch.runs.some((run) => run.verdict === "approved"))) {
        throw new LabError("Aprueba al menos un resultado de esa versión antes de validarla.", 409);
      }
      state.candidateId = versionId;
    });
  }

  return { snapshot, assetPath, addPhoto, addCutout, startBatch, review, chooseCandidate };
}
