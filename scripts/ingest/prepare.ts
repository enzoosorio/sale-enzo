import { execFileSync } from "node:child_process";
import { link, mkdir, readFile, realpath, stat, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join, relative, sep } from "node:path";
import { parseArgs } from "node:util";
import { config } from "dotenv";
import { completeBrands } from "@/lib/ingest/brand";
import { BATCH_NAME_PATTERN, INGEST_ROOT } from "@/lib/ingest/manifest";
import { arrangeBatch, updatePaths } from "./arrange";
import { describeBatch } from "./describe";
import { writeReports } from "./report";
import { batchSource } from "./source";
import { inventoryBatch, loadManifest, readBatchLayout, saveManifest } from "./workspace";

const usage = `npm run ingest:prepare -- <ZIP o carpeta> [--batch <nombre>]
Agrega --describe <máximo de fotos> para enviar esas fotos a OpenAI.
Agrega --group para crear la propuesta local a partir de las descripciones ya guardadas.
Vuelve a ejecutar el comando inicial para refrescar la hoja después de mover fotos.`;

async function takeLock(path: string) {
  const owner = String(process.pid);
  try {
    await writeFile(path, owner, { flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    const previous = (await readFile(path, "utf8")).trim();
    let stale = false;
    if (/^[1-9]\d*$/.test(previous)) {
      try { process.kill(Number(previous), 0); } catch (probe) { stale = (probe as NodeJS.ErrnoException).code === "ESRCH"; }
    } else {
      stale = Date.now() - (await stat(path)).mtimeMs > 60_000;
    }
    if (!stale) throw new Error("Ya hay otra ejecución trabajando en ese lote.");
    const recovery = `${path}.recovery`;
    await link(path, recovery);
    try {
      const [lock, snapshot] = await Promise.all([stat(path), stat(recovery)]);
      if (lock.ino !== snapshot.ino || (await readFile(path, "utf8")).trim() !== previous) {
        throw new Error("Otra ejecución recuperó el lote.");
      }
      await unlink(path);
      await writeFile(path, owner, { flag: "wx" });
    } finally {
      await unlink(recovery);
    }
  }
  return async () => unlink(path);
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      batch: { type: "string" }, describe: { type: "string" }, group: { type: "boolean" }, help: { type: "boolean" },
    },
  });
  if (values.help) {
    console.log(usage);
    return;
  }
  if (positionals.length !== 1) throw new Error(usage);
  const describeLimit = values.describe === undefined ? 0 : Number(values.describe);
  if (values.describe !== undefined && (!Number.isSafeInteger(describeLimit) || describeLimit < 1 || describeLimit > 500)) {
    throw new Error("Usa --describe con un máximo de 1 a 500 fotos.");
  }
  const path = await realpath(positionals[0]);
  const info = await stat(path);
  const source = batchSource(path, info);
  const label = basename(path, source.kind === "zip" ? extname(path) : "");
  const batch = values.batch ?? label.toLowerCase().normalize("NFD").replace(/\p{Diacritic}/gu, "")
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  if (!BATCH_NAME_PATTERN.test(batch) || batch === "inbox" || batch === "tools") throw new Error("Nombre de lote inválido.");

  const gitPath = execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { encoding: "utf8" }).trim();
  const mainRoot = dirname(gitPath);
  const base = join(mainRoot, INGEST_ROOT);
  const root = join(base, batch);
  const relation = relative(path, root);
  if (source.kind === "folder" && !isAbsolute(relation) && relation !== ".." && !relation.startsWith(".." + sep)) {
    throw new Error("La salida del lote quedaría dentro de la carpeta de entrada.");
  }
  await mkdir(base, { recursive: true });
  const release = await takeLock(join(base, `.${batch}.lock`));
  try {
    const manifest = await loadManifest(root) ?? await inventoryBatch(base, batch, path, source);
    if (manifest.source.ref !== path || manifest.source.kind !== source.kind) {
      throw new Error("Ese nombre corresponde a un lote de otra fuente. Usa --batch para elegir otro.");
    }
    let layout = await readBatchLayout(root, manifest);
    try {
      if (describeLimit) {
        config({ path: [join(mainRoot, ".env.local"), join(mainRoot, ".env")], quiet: true });
        const count = await describeBatch(root, manifest, layout, describeLimit);
        console.log(`${count} solicitudes de visión registradas.`);
      }
      const filled = completeBrands(manifest.photos);
      if (filled) console.log(`${filled} marcas completadas a partir del texto leído en la foto.`);
      if (values.group) {
        await arrangeBatch(root, manifest, layout);
      }
    } finally {
      if (values.group) layout = await readBatchLayout(root, manifest);
      updatePaths(manifest, layout);
      await saveManifest(root, manifest);
      const summary = await writeReports(root, manifest, layout);
      console.log(JSON.stringify(summary, null, 2));
      console.log(join(root, "contactos.html"));
    }
  } finally {
    await release();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
