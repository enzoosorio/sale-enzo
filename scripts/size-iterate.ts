/**
 * Scores the size reader against the owner-verified truth (scripts/fixtures/size-truth.json).
 * Read-only; spends OpenAI credits (2 reads per draft, plus 2 zoom reads on the empty ones).
 *
 *   node --conditions=react-server --import tsx scripts/size-iterate.ts --env <.env> [--label v1] [--no-zoom]
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { config } from "dotenv";
import { createClient } from "@supabase/supabase-js";
import { loadExtractionContext } from "../src/lib/catalog/catalogContext";
import { openai, visionModel } from "../src/lib/openai";
import { presignGet } from "../src/lib/r2";
import { extractSizeConsensus } from "../src/lib/catalog/visionExtract";
import { extractSizeFromZoom } from "../src/lib/catalog/sizeZoom";

const arg = (name: string, fallback: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : fallback;
};
config({ path: arg("env", ".env") });
const label = arg("label", "run");
const zoom = !process.argv.includes("--no-zoom");
const out = "scripts/fixtures/size-iterate";
const db = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_SECRET_KEY!, { auth: { persistSession: false } });

type Img = { original_key: string | null; shot_role: string | null; position: number };
type Truth = { draft: string; sku: string; size: string | null };

async function main() {
  const truth = JSON.parse(await readFile("scripts/fixtures/size-truth.json", "utf8")) as Truth[];
  const { data, error } = await db
    .schema("staging")
    .from("product_drafts")
    .select("id, images:draft_images(original_key, shot_role, position)")
    .in("id", truth.map((t) => t.draft));
  if (error) throw error;
  const ctx = { ...(await loadExtractionContext(db)), catalog: [] };
  await mkdir(out, { recursive: true });

  const rows: Array<Record<string, unknown> & { verdict: string }> = [];
  for (const t of truth) {
    const imgs = ((data!.find((d) => d.id === t.draft)?.images ?? []) as Img[])
      .filter((i) => i.original_key)
      .sort((a, b) => a.position - b.position);
    const photos = await Promise.all(imgs.map(async (i) => ({ url: await presignGet(i.original_key!, undefined, 900), role: i.shot_role as never })));
    const model = visionModel();
    let result = await extractSizeConsensus(openai(), ctx, { images: photos }, { model });
    let via = "full";
    if (zoom && !result.size) {
      const detail = imgs.find((i) => i.shot_role === "label") ?? imgs.find((i) => i.shot_role === "detail");
      if (detail) {
        const bytes = new Uint8Array(await (await fetch(await presignGet(detail.original_key!, undefined, 900))).arrayBuffer());
        const z = await extractSizeFromZoom(openai(), bytes, { model });
        if (z.size) { result = z; via = "zoom"; }
        else result = { ...result, reads: [...result.reads, ...z.reads] };
      }
    }
    const got = result.size;
    const verdict = got === t.size ? (got ? "OK" : "OK-vacía") : got && t.size ? "MAL" : got ? "INVENTA" : "FALTA";
    const row = { sku: t.sku, truth: t.size, got, via, verdict, reads: result.reads };
    console.log(`${t.sku} verdad=${t.size ?? "-"} leída=${got ?? "-"} (${via}) ${verdict}  ${result.reads.map((r) => `${r.size ?? "-"}@${(r.confidence ?? 0).toFixed(2)}`).join(" ")}`);
    rows.push(row);
  }
  await writeFile(path.join(out, `${label}.json`), JSON.stringify(rows, null, 2));
  const n = (v: string) => rows.filter((r) => r.verdict === v).length;
  const legible = truth.filter((t) => t.size).length;
  console.log(`\n[${label}] bien ${n("OK")}/${legible} legibles (${Math.round((100 * n("OK")) / legible)}%) | vacías correctas ${n("OK-vacía")} | MAL ${n("MAL")} | INVENTA ${n("INVENTA")} | FALTA ${n("FALTA")}`);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
