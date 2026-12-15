import { execFileSync } from "node:child_process";
import { realpath } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { config } from "dotenv";
import { INGEST_ROOT } from "@/lib/ingest/manifest";
import { planImport } from "./import-plan";

const usage = `npm run ingest:import -- <lote> [--dry-run] [--folder 001-prenda] [--limit 3]
npm run ingest:import -- <lote> --apply [--folder 001-prenda] [--limit 3] [--analyze]

Por defecto solo muestra el plan. --apply guarda borradores y sus originales.
--analyze usa OpenAI después de la subida. Conserva toda prenda como pendiente de revisión.
Ruta opcional para --apply: --env-file <ruta>`;

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      help: { type: "boolean" }, "dry-run": { type: "boolean" }, apply: { type: "boolean" },
      folder: { type: "string", multiple: true }, limit: { type: "string" },
      analyze: { type: "boolean" }, "env-file": { type: "string" },
    },
  });
  if (values.help) {
    console.log(usage);
    return;
  }
  if (positionals.length !== 1 || (values.apply && values["dry-run"]) || (!values.apply && values.analyze)) {
    throw new Error(usage);
  }
  const limit = values.limit === undefined ? undefined : Number(values.limit);
  if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1 || limit > 999)) {
    throw new Error("Usa --limit entre 1 y 999.");
  }
  const gitDir = execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { encoding: "utf8" }).trim();
  const mainRoot = dirname(gitDir);
  const [lot] = positionals;
  const root = await realpath(/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(lot) ? join(mainRoot, INGEST_ROOT, lot) : resolve(lot));
  const plan = await planImport(root, values.folder);
  const garments = plan.garments.slice(0, limit);
  if (!values.apply) {
    console.log(JSON.stringify({ dryRun: true, ...plan, garments }, null, 2));
    return;
  }
  if (!garments.length) throw new Error("No hay carpetas con fotos para importar.");

  const envPaths = values["env-file"] ? [resolve(values["env-file"])] : [join(mainRoot, ".env.local"), join(mainRoot, ".env")];
  const env = config({ path: envPaths, quiet: true, override: !!values["env-file"] });
  if (values["env-file"] && env.error) throw new Error("No se pudo leer el archivo indicado en --env-file.");
  if (values.analyze && !process.env.OPENAI_API_KEY) throw new Error("Falta OPENAI_API_KEY para --analyze.");
  const { importGarments } = await import("./import-apply");
  const results = await importGarments(root, plan.batch, garments, !!values.analyze);
  console.log(JSON.stringify({ batch: plan.batch, results }, null, 2));
  if (values.analyze) {
    // stderr, so the JSON above stays machine-readable.
    const { usageTracker, formatUsageReport } = await import("@/lib/openaiUsage");
    console.error(`\n${formatUsageReport(usageTracker.snapshot(), results.length)}`);
  }
  if (results.some(({ errors }) => errors.length)) process.exitCode = 1;
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
