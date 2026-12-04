import { config } from "dotenv";
import { execFileSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { setTimeout } from "node:timers/promises";
import { parseArgs } from "node:util";
import { makeLocalRenditions } from "@/lib/capture/localRenditions";
import { processLocalPhoto } from "@/lib/capture/localPhotoJob";
import { compareCutouts } from "./photos/cutout-comparison";
import { CUTOUT_ENGINES, loadCutoutEngine, sourceBytes, type EngineName } from "./photos/local-tools";
import { openPhotoQueue } from "./photos/queue";

const usage = `npm run photos:process -- --engine green|birefnet|imgly [--watch] [--limit 25]
npm run photos:process -- --dry-run [--limit 25]
npm run photos:process -- --compare <carpeta> --output <carpeta-nueva>
npm run photos:process -- --sample <foto> --engine <motor> --output <archivo.webp>
Opciones de ruta: --env-file <ruta> --tools-dir <ruta>`;

async function main() {
  const { values } = parseArgs({
    options: {
      help: { type: "boolean" }, watch: { type: "boolean" }, "dry-run": { type: "boolean" },
      engine: { type: "string" }, limit: { type: "string", default: "25" },
      "env-file": { type: "string" }, "tools-dir": { type: "string" },
      compare: { type: "string" }, sample: { type: "string" }, output: { type: "string" },
    },
  });
  if (values.help) {
    console.log(usage);
    return;
  }
  const limit = Number(values.limit);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) throw new Error("Usa --limit entre 1 y 500.");
  const name = values.engine as EngineName | undefined;
  if (name && !CUTOUT_ENGINES.includes(name)) throw new Error("Motor de recorte desconocido.");
  if ((values.compare || values.sample) && (!values.output || values.watch || values["dry-run"] || (values.compare && values.sample))) {
    throw new Error("Usa --compare o --sample por separado y especifica --output.");
  }

  const gitDir = execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { encoding: "utf8" }).trim();
  const mainRoot = dirname(gitDir);
  const toolsDir = resolve(values["tools-dir"] ?? join(mainRoot, "ingest", "tools"));
  if (values.compare) {
    if (!await compareCutouts(resolve(values.compare), resolve(values.output!), toolsDir)) process.exitCode = 1;
    return;
  }
  if (!values["dry-run"] && !name) throw new Error("Selecciona el motor con --engine.");
  if (values.sample && name) {
    const bytes = await sourceBytes(await readFile(values.sample), values.sample, toolsDir);
    const result = await makeLocalRenditions(bytes, "front", await loadCutoutEngine(name, toolsDir));
    await writeFile(values.output!, result.full, { flag: "wx" });
    console.log(JSON.stringify(result.fields, null, 2));
    return;
  }
  if (values.output) throw new Error("--output solo se usa con --compare o --sample.");
  if (values.watch && values["dry-run"]) throw new Error("Usa --dry-run para consultar una tanda.");

  const envPath = values["env-file"] ? [resolve(values["env-file"])] : [join(mainRoot, ".env.local"), join(mainRoot, ".env")];
  config({ path: envPath, quiet: true });
  const cutout = name && !values["dry-run"] ? await loadCutoutEngine(name, toolsDir) : null;
  const queue = await openPhotoQueue(!!cutout);
  const stop = new AbortController();
  const onInterrupt = () => stop.abort();
  process.once("SIGINT", onInterrupt);
  process.once("SIGTERM", onInterrupt);
  try {
    const io = cutout ? queue.jobIO(cutout, toolsDir) : null;
    do {
      try {
        const pending = await queue.list(limit);
        for (const photo of pending) {
          if (stop.signal.aborted) break;
          if (!io) {
            console.log(`${photo.product_drafts.sku} · ${photo.shot_role ?? "sin rol"} · ${photo.id}`);
            continue;
          }
          try {
            const status = await processLocalPhoto(photo, io);
            console.log(`${photo.product_drafts.sku} · ${photo.id} · ${status}`);
            if (status === "failed" && !values.watch) process.exitCode = 1;
          } catch (error) {
            console.error(`${photo.id} · ${error instanceof Error ? error.message : String(error)}`);
            if (!values.watch) process.exitCode = 1;
          }
        }
        if (!values.watch) console.log(`${pending.length} fotos en esta tanda.`);
      } catch (error) {
        if (!values.watch) throw error;
        console.error(error instanceof Error ? error.message : String(error));
      }
      if (values.watch && !stop.signal.aborted) {
        await setTimeout(5000, undefined, { signal: stop.signal }).catch(() => undefined);
      }
    } while (values.watch && !stop.signal.aborted);
  } finally {
    process.off("SIGINT", onInterrupt);
    process.off("SIGTERM", onInterrupt);
    await queue.close();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
