import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { IRON_PROMPT } from "../../src/lib/retouch/gemini";

export const MAX_BATCH_SIZE = 5;
export const HOLDOUT_TARGET = 10;

export const REVISED_PROMPT = [
  "Edit this second-hand garment photograph as a conservative documentary retouch.",
  "Make only a subtle local lightness correction to broad shadows caused by wrinkles in plain fabric.",
  "Preserve the exact crop, shadows around the garment, silhouette, texture, color, cutout edges and tiny openings.",
  "Keep every logo, letter, print, label, stitch, seam, zipper and button exactly as photographed, including anything blurry, incomplete or worn.",
  "Preserve small holes, stains, faded areas, loose threads, pilling and any other wear or damage.",
  "Leave an area untouched whenever you cannot confidently identify a shadow as a wrinkle.",
  "Return only the edited image.",
].join(" ");

export const modeSchema = z.enum(["current", "revised", "protected"]);
export const cohortSchema = z.enum(["tuning", "holdout"]);
export const verdictSchema = z.enum(["approved", "dubious", "rejected"]);
const versionSchema = z.object({ id: z.string(), mode: modeSchema, prompt: z.string() });
const runSchema = z.object({
  id: z.uuid(),
  photoId: z.string(),
  source: z.enum(["original", "cutout"]),
  status: z.enum(["running", "ready", "failed"]),
  verdict: verdictSchema.optional(),
  error: z.string().optional(),
  durationMs: z.number().optional(),
});
const batchSchema = z.object({
  id: z.uuid(), cohort: cohortSchema, versionId: z.string(), createdAt: z.string(),
  estimatedMicros: z.number().int().nonnegative(), runs: z.array(runSchema),
});
const labSchema = z.object({
  photos: z.array(z.object({ id: z.string(), name: z.string(), cohort: cohortSchema, hasCutout: z.boolean() })),
  versions: z.array(versionSchema),
  batches: z.array(batchSchema),
  candidateId: z.string().optional(),
});

export type Lab = z.infer<typeof labSchema>;
export type Batch = z.infer<typeof batchSchema>;
export type Run = z.infer<typeof runSchema>;
export type Mode = z.infer<typeof modeSchema>;
export type Version = z.infer<typeof versionSchema>;

export function getVersion(mode: Mode, editedPrompt?: string): Version {
  const prompt = mode === "current" ? IRON_PROMPT : (editedPrompt || REVISED_PROMPT);
  const id = createHash("sha256").update(`${mode}\n${prompt}`).digest("hex");
  return { mode, prompt, id };
}

export function createStore(directory: string) {
  const file = join(directory, "state.json");
  let state: Lab;
  let pending = Promise.resolve();

  async function save(next: Lab) {
    const temp = join(directory, `state-${randomUUID()}.tmp`);
    await writeFile(temp, JSON.stringify(next, null, 2), "utf8");
    await rename(temp, file);
    state = next;
  }

  return {
    directory,
    async open() {
      await mkdir(directory, { recursive: true });
      const saved = await readFile(file, "utf8").catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
        return undefined;
      });
      state = saved ? labSchema.parse(JSON.parse(saved)) : { photos: [], versions: [], batches: [] };
      let interrupted = false;
      for (const batch of state.batches) {
        for (const run of batch.runs.filter((run) => run.status === "running")) {
          run.status = "failed";
          run.error = "La ejecución se interrumpió. El estimado de la tanda se conserva.";
          interrupted = true;
        }
      }
      if (interrupted) await save(state);
    },
    read: () => state,
    change<T>(update: (next: Lab) => T | Promise<T>) {
      const result = pending.then(async () => {
        const next = structuredClone(state);
        const value = await update(next);
        await save(next);
        return value;
      });
      pending = result.then(() => undefined, () => undefined);
      return result;
    },
  };
}

export type Store = ReturnType<typeof createStore>;

export function spentMicros(state: Lab) {
  return state.batches.reduce((total, batch) => total + batch.estimatedMicros, 0);
}
