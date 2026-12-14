import { readFile, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { makeLocalRenditions } from "@/lib/capture/localRenditions";
import type { CutoutQuality } from "@/lib/capture/imageOps";
import { loadCutoutEngine, sourceBytes, type EngineName } from "./local-tools";

export type ComparisonResult =
  | { engine: EngineName; result: string; quality: CutoutQuality | null; milliseconds: number }
  | { engine: EngineName; error: string };

export interface ComparisonRequest {
  engine: EngineName;
  files: string[];
  output: string;
  toolsDir: string;
}

const message = (cause: unknown) => cause instanceof Error ? cause.message : String(cause);

async function compareEngine({ engine, files, output, toolsDir }: ComparisonRequest): Promise<ComparisonResult[]> {
  let run;
  try {
    run = await loadCutoutEngine(engine, toolsDir);
  } catch (cause) {
    return files.map(() => ({ engine, error: message(cause) }));
  }
  const results: ComparisonResult[] = [];
  for (const [index, path] of files.entries()) {
    const start = performance.now();
    try {
      const bytes = await sourceBytes(await readFile(path), path, toolsDir);
      const { full, fields } = await makeLocalRenditions(bytes, "front", run);
      const result = `${index + 1}-${engine}.webp`;
      await writeFile(join(output, result), full);
      results.push({ engine, result, quality: fields.cutout_quality, milliseconds: Math.round(performance.now() - start) });
    } catch (cause) {
      results.push({ engine, error: message(cause) });
    }
    console.log(`${engine} · ${index + 1}/${files.length} · ${basename(path)}`);
  }
  return results;
}

process.once("message", async (request: ComparisonRequest) => {
  const results = await compareEngine(request);
  process.send?.(results, () => process.disconnect?.());
});
