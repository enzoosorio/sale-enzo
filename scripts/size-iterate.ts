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
import { openai } from "../src/lib/openai";
import { presignGet } from "../src/lib/r2";
import { extractSize, extractSizeFromZoom } from "../src/lib/catalog/sizeZoom";

const arg = (name: string, fallback: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : fallback;
};
config({ path: arg("env", ".env") });
const label = arg("label", "run");
const zoom = !process.argv.includes("--no-zoom");
// Only the drafts the full-photo pass left empty (skip the first pass, reuse its verdict).
const zoomOnly = process.argv.includes("--zoom-only");
const out = "scripts/fixtures/size-iterate";
const db = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_SECRET_KEY!, { auth: { persistSession: false } });

type Img = { original_key: string | null; shot_role: string | null; position: number };
type Truth = { draft: string; sku: string; size: string | null };

async function detailBytes(imgs: Img[]): Promise<Uint8Array | null> {
  const d = imgs.find((i) => i.shot_role === "label") ?? imgs.find((i) => i.shot_role === "detail");
  return d ? new Uint8Array(await (await fetch(await presignGet(d.original_key!, undefined, 900))).arrayBuffer()) : null;
}

async function main() {
  let truth = JSON.parse(await readFile("scripts/fixtures/size-truth.json", "utf8")) as Truth[];
  if (zoomOnly) truth = truth.filter((t) => ["SE-0011", "SE-0015", "SE-0027", "SE-0031", "SE-0033", "SE-0037"].includes(t.sku));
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
    const result = zoomOnly
      ? { ...(await extractSizeFromZoom(openai(), (await detailBytes(imgs))!)), via: "zoom" as const }
      : await extractSize(openai(), ctx, photos, async () => (zoom ? detailBytes(imgs) : null));
    const via = result.size ? result.via : "full";    const got = result.size;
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
