import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { config } from "dotenv";
import { ZodError } from "zod";
import { createLab, LabError, MAX_UPLOAD_BYTES, type Billing } from "./lab";
import { createStore } from "./store";

const HOST = "127.0.0.1";
const PORT = 4387;
const ORIGIN = `http://${HOST}:${PORT}`;
const HERE = dirname(fileURLToPath(import.meta.url));
const MAX_JSON_BYTES = 32 * 1024;
const STATIC_FILES = new Map([
  ["/", ["index.html", "text/html; charset=utf-8"]],
  ["/lab.css", ["lab.css", "text/css; charset=utf-8"]],
  ["/lab.mjs", ["lab.mjs", "text/javascript; charset=utf-8"]],
]);

function micros(value: string | undefined, name: string) {
  if (!value || !/^\d+(?:\.\d{1,6})?$/.test(value)) throw new Error(`--${name} debe ser un importe en USD con hasta 6 decimales.`);
  const converted = Math.round(Number(value) * 1_000_000);
  if (!Number.isSafeInteger(converted) || converted <= 0) throw new Error(`--${name} debe ser mayor a cero.`);
  return converted;
}

function options() {
  const { values } = parseArgs({ options: {
    live: { type: "boolean" },
    "budget-usd": { type: "string" },
    "image-usd": { type: "string" },
    "detection-usd": { type: "string" },
    out: { type: "string" },
  } });
  const billing: Billing = values.live ? {
    live: true,
    budgetMicros: micros(values["budget-usd"], "budget-usd"),
    imageMicros: micros(values["image-usd"], "image-usd"),
    detectionMicros: micros(values["detection-usd"], "detection-usd"),
  } : { live: false, budgetMicros: 0, imageMicros: 0, detectionMicros: 0 };
  if (!billing.live && [values["budget-usd"], values["image-usd"], values["detection-usd"]].some(Boolean)) {
    throw new Error("Usa --live para configurar un presupuesto de Gemini.");
  }
  const commonGit = execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd: HERE, encoding: "utf8" }).trim();
  const root = dirname(commonGit);
  const directory = join(values.out ? resolve(values.out) : join(root, "ingest", "iron-lab"), billing.live ? "real" : "simulacion");
  if (billing.live) {
    for (const env of [".env.local", ".env"]) config({ path: join(root, env), quiet: true });
    if (!process.env.GEMINI_API_KEY) throw new Error("Configura GEMINI_API_KEY para ejecutar Gemini.");
  }
  return { billing, directory };
}

async function readBody(request: IncomingMessage, limit: number) {
  if (Number(request.headers["content-length"]) > limit) throw new LabError("El archivo supera el tamaño permitido.", 413);
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of request) {
    length += chunk.length;
    if (length > limit) throw new LabError("El archivo supera el tamaño permitido.", 413);
    chunks.push(chunk);
  }
  if (!length) throw new LabError("La solicitud está vacía.");
  return Buffer.concat(chunks, length);
}

async function readJson(request: IncomingMessage): Promise<unknown> {
  try {
    return JSON.parse((await readBody(request, MAX_JSON_BYTES)).toString("utf8"));
  } catch (error) {
    if (error instanceof LabError) throw error;
    throw new LabError("La solicitud debe ser JSON.");
  }
}

function json(response: ServerResponse, data: unknown, status = 200) {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" }).end(JSON.stringify(data));
}

async function main() {
  const { billing, directory } = options();
  const store = createStore(directory);
  const lab = createLab(store, billing);
  let ready = false;
  const server = createServer(async (request, response) => {
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    response.setHeader("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    try {
      if (request.headers.host !== `${HOST}:${PORT}`) throw new LabError("Usa la dirección local del laboratorio.", 403);
      if (!ready) throw new LabError("El laboratorio está iniciando.", 503);
      const url = new URL(request.url ?? "/", ORIGIN);
      if (request.method === "GET") {
        const page = STATIC_FILES.get(url.pathname);
        if (page) {
          const [file, contentType] = page;
          response.setHeader("Content-Type", contentType);
          return response.end(await readFile(join(HERE, file)));
        }
        if (url.pathname === "/api/lab") return json(response, lab.snapshot());
        if (url.pathname === "/api/tune") return json(response, await lab.tuneInfo(url.searchParams.get("run")));
        if (url.pathname === "/informe.json") {
          response.setHeader("Content-Disposition", 'attachment; filename="informe-planchado.json"');
          return json(response, lab.snapshot());
        }
        if (url.pathname.startsWith("/media/")) {
          const bytes = await readFile(lab.assetPath(url.pathname.slice("/media/".length))).catch((error: NodeJS.ErrnoException) => {
            if (error.code === "ENOENT") throw new LabError("Imagen inexistente.", 404);
            throw error;
          });
          response.setHeader("Content-Type", "image/webp");
          return response.end(bytes);
        }
      }
      if (request.method === "POST") {
        if (request.headers.origin !== ORIGIN) throw new LabError("Origen de solicitud inválido.", 403);
        switch (url.pathname) {
          case "/api/photos": {
            const bytes = await readBody(request, MAX_UPLOAD_BYTES);
            const photo = await lab.addPhoto(bytes, url.searchParams.get("name") ?? "Foto", url.searchParams.get("cohort"));
            return json(response, photo, 201);
          }
          case "/api/cutouts": {
            const bytes = await readBody(request, MAX_UPLOAD_BYTES);
            await lab.addCutout(url.searchParams.get("id") ?? "", bytes);
            return json(response, {});
          }
          case "/api/batches":
            return json(response, await lab.startBatch(await readJson(request)), 202);
          case "/api/reviews":
            await lab.review(await readJson(request));
            return json(response, {});
          case "/api/tune":
            return json(response, await lab.tune(await readJson(request)));
          case "/api/candidate":
            await lab.chooseCandidate(await readJson(request));
            return json(response, {});
        }
      }
      throw new LabError("Ruta inexistente.", 404);
    } catch (error) {
      if (error instanceof LabError) return json(response, { error: error.message }, error.status);
      if (error instanceof ZodError) return json(response, { error: "Revisa la selección y los campos enviados." }, 400);
      console.error(error);
      return json(response, { error: "El laboratorio encontró un error local." }, 500);
    }
  });
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(PORT, HOST, resolve));
  try {
    await store.open();
    ready = true;
  } catch (error) {
    server.close();
    throw error;
  }
  console.log(`Laboratorio de planchado: ${ORIGIN} (${billing.live ? "Gemini" : "simulación, sin costo"})`);
  console.log(`Resultados: ${directory}`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
