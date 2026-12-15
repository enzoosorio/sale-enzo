/**
 * DRY-RUN ONLY. Shows, per draft, the current size vs the one the new prompt reads
 * (two reads that must agree). There is deliberately no write path in this file.
 *
 *   node --conditions=react-server --import tsx scripts/backfill-size.ts --env <.env>            # estimate only, no OpenAI calls
 *   node --conditions=react-server --import tsx scripts/backfill-size.ts --env <.env> --run      # spends OpenAI credits
 *
 * Rules the eventual write step must keep (reported here as `action`):
 *   - fill ONLY drafts whose size is empty;
 *   - never touch a size that already has a value, and never one the owner typed (field_source.size === "user").
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { config } from "dotenv";
import { createClient } from "@supabase/supabase-js";
import { loadExtractionContext } from "../src/lib/catalog/catalogContext";
import { openai, visionModel } from "../src/lib/openai";
import { presignGet } from "../src/lib/r2";
import { extractSize } from "../src/lib/catalog/sizeZoom";
import { readFileSync } from "node:fs";

const arg = (name: string, fallback: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : fallback;
};
config({ path: arg("env", ".env") });
const run = process.argv.includes("--run");
const limit = Number(arg("limit", "500"));
const reads = Number(arg("reads", "2"));
const out = arg("out", "scripts/fixtures/size-backfill");

// --skip-truth: leave out the drafts already scored in scripts/fixtures/size-truth.json
const skip = new Set<string>(process.argv.includes("--skip-truth") ? (JSON.parse(readFileSync("scripts/fixtures/size-truth.json", "utf8")) as Array<{ draft: string }>).map((t) => t.draft) : []);
const db = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_SECRET_KEY!, { auth: { persistSession: false } });

type Img = { original_key: string | null; shot_role: string | null; position: number };

async function main() {
  const { data, error } = await db
    .schema("staging")
    .from("product_drafts")
    .select("id, sku, status, size, field_source, images:draft_images(original_key, shot_role, position)")
    .not("status", "in", "(published,discarded)")
    .order("created_at", { ascending: true })
    .limit(500);
  if (error) throw error;

  const drafts = (data ?? [])
    .filter((d) => (d.images as Img[]).some((i) => i.original_key && (i.shot_role === "label" || i.shot_role === "detail")))
    .filter((d) => !skip.has(d.id as string))
    .slice(0, limit);
  const images = drafts.reduce((n, d) => n + (d.images as Img[]).filter((i) => i.original_key).length, 0);
  const calls = drafts.length * reads;
  console.log(`${drafts.length} drafts with label/detail, ${images} photos, ${calls} vision calls (${reads} reads each).`);
  console.log(`Model: ${visionModel()}. Each call sends the draft's photos (~${(images / drafts.length).toFixed(1)} per draft) + the ~3k-token prompt.`);
  if (!run) {
    console.log("Estimate only: pass --run to call OpenAI. Nothing was spent or written.");
    return;
  }

  const ctx = await loadExtractionContext(db);
  await mkdir(out, { recursive: true });
  const rows: Array<Record<string, any>> = [];
  for (const d of drafts) {
    const imgs = (d.images as Img[]).filter((i) => i.original_key).sort((a, b) => a.position - b.position);
    const photos = await Promise.all(
      imgs.map(async (i) => ({ url: await presignGet(i.original_key!, undefined, 900), role: i.shot_role as never })),
    );
    const current = (d.size as string | null) ?? null;
    const source = (d.field_source as Record<string, string> | null)?.size ?? null;
    let result;
    try {
      result = await extractSize(openai(), { ...ctx, catalog: [] }, photos, async () => {
        const detail = imgs.find((i) => i.shot_role === "label") ?? imgs.find((i) => i.shot_role === "detail");
        return detail ? new Uint8Array(await (await fetch(await presignGet(detail.original_key!, undefined, 900))).arrayBuffer()) : null;
      });
    } catch (e) {
      rows.push({ draft: d.id, current, error: String(e) });
      continue;
    }
    const protectedValue = current !== null || source === "user";
    const action = protectedValue ? "keep (already set)" : result.status === "agreed" ? `fill ${result.size}` : result.status === "doubtful" ? "leave empty (doubtful)" : "leave empty";
    const row = { sku: d.sku, draft: d.id, current, source, new: result.size, via: result.via, status: result.status, action, reads: result.reads };
    console.log(JSON.stringify(row));
    rows.push(row);
  }
  await writeFile(path.join(out, "dry-run.json"), JSON.stringify(rows, null, 2));
  const count = (f: (r: Record<string, any>) => boolean) => rows.filter(f).length;
  console.log(
    `\nTotal ${rows.length}: fill ${count((r) => r.action?.startsWith("fill"))}, doubtful ${count((r) => r.status === "doubtful")}, empty ${count((r) => r.action === "leave empty")}, kept ${count((r) => r.action?.startsWith("keep"))}.`,
  );
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
