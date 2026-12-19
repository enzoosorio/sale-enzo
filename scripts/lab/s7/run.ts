import { createHash } from "node:crypto";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { parse } from "dotenv";
import sharp from "sharp";
import { geminiProvider, PROTECTED_IRON_PROMPT } from "../../../src/lib/retouch/gemini";
import { prepareIronInput } from "../../../src/lib/retouch/protectedIron";

const root = process.env.S7_ROOT!;
const out = join(process.cwd(), "ingest", "iron-lab", "s7");
const cached = join(root, "ingest", "iron-lab", "real", "tanda-02");
const photos = [
  { id: "SE-0056", path: join(out, "SE-0056.cutout.webp") },
  { id: "SE-0057", path: join(out, "SE-0057.cutout.webp") },
  { id: "IMG-1588", path: join(cached, "feeb5de5bf476060b62cc022cb81c5885039dfaf9de685cc6250c8178a8e94db.cutout.webp") },
  { id: "IMG-1590", path: join(cached, "2f1e988d4b86be091af989d12a2e77ea6689da91caa8421f85bc01c4ee12c8e0.cutout.webp") },
];
const models = ["gemini-3.1-flash-lite-image", "gemini-nano-banana-2.1"];
const hash = (data: Buffer) => createHash("sha256").update(data).digest("hex");

async function main() {
  const cfg = parse(await readFile(join(root, ".env")));
  if (!cfg.GEMINI_API_KEY) throw new Error("No se encontró la credencial de Gemini");
  const results = join(out, "results");
  await mkdir(results, { recursive: true });
  for (const photo of photos) {
    const cutout = await readFile(photo.path);
    const input = await prepareIronInput(cutout);
    await writeFile(join(results, photo.id + ".input.jpg"), input.bytes);
    for (const model of models) {
      const prefix = join(results, photo.id + "." + model);
      let apiStatus: number | undefined;
      let usage: unknown;
      const auditedFetch: typeof fetch = async (url, init) => {
        const body = JSON.parse(String(init?.body));
        body.response_format.image_size = "1K";
        const response = await fetch(url, { ...init, body: JSON.stringify(body) });
        apiStatus = response.status;
        const data = await response.clone().json().catch(() => null);
        if (!response.ok) {
          const error = String(data?.error?.message ?? '').slice(0, 350);
          throw new Error("HTTP " + response.status + " " + error);
        }
        usage = data?.usage ?? data?.usageMetadata;
        return response;
      };
      const metaFile = prefix + ".json";
      const now = performance.now();
      const prior = await readFile(metaFile, "utf8").catch(() => "");
      if (prior) continue;
      await writeFile(metaFile, JSON.stringify({ status: "started", photo: photo.id, model }), { flag: "wx" });
      let record: Record<string, unknown>;
      try {
        const guide = await geminiProvider(cfg.GEMINI_API_KEY, model, auditedFetch, PROTECTED_IRON_PROMPT).iron(input);
        const elapsedMs = Math.round(performance.now() - now);
        await sharp(guide.bytes).jpeg({ quality: 97 }).toFile(prefix + ".guide.jpg");
        const image = await sharp(guide.bytes).metadata();
        record = { status: "ok", elapsedMs, width: image.width, height: image.height };
      } catch (error) {
        const e = error as Error & { cause?: { code?: string } };
        record = { status: "error", message: e.message, cause: e.cause?.code, elapsedMs: Math.round(performance.now() - now) };
      }
      const row = { photo: photo.id, model, apiStatus, usage, cutoutSha256: hash(cutout), inputSha256: hash(input.bytes), ...record };
      await writeFile(metaFile, JSON.stringify(row, null, 2));
      console.log(JSON.stringify(row));
    }
  }
}
void main().catch((e) => { console.error(e.message); process.exitCode = 1; });

