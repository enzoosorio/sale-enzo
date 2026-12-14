/**
 * Measures how many sizes the vision extraction reads from the real label/detail photos.
 *
 *   node --conditions=react-server --import tsx scripts/eval-size.ts --env <path to .env> [--n 15]
 *
 * Runs the CURRENT prompt (./visionExtract) and, when present, the previous one
 * (src/lib/catalog/visionExtract.old.ts, a `git show` copy) on the same drafts, writes the
 * size + confidence per run to results.json and saves the label photo of each draft next to
 * it so the ground truth can be checked by eye. Read-only: nothing is written to the database.
 */
import { access, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { config } from "dotenv";
import { createClient } from "@supabase/supabase-js";
import { loadExtractionContext } from "../src/lib/catalog/catalogContext";
import { openai, visionModel } from "../src/lib/openai";
import { presignGet } from "../src/lib/r2";

const arg = (name: string, fallback: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : fallback;
};
config({ path: arg("env", ".env") });
const n = Number(arg("n", "15"));
const out = arg("out", "scripts/fixtures/size-eval");

const db = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_SECRET_KEY!, { auth: { persistSession: false } });

async function main() {
  const { extractFromPhotos: current } = await import("../src/lib/catalog/visionExtract");
  const oldPath = path.resolve("src/lib/catalog/visionExtract.old.ts");
  const hasOld = await access(oldPath).then(() => true, () => false);
  const previous = hasOld ? ((await import(/* @vite-ignore */ oldPath)) as typeof import("../src/lib/catalog/visionExtract")).extractFromPhotos : null;

  const { data, error } = await db
    .schema("staging")
    .from("product_drafts")
    .select("id, status, images:draft_images(id, original_key, shot_role, position)")
    .not("status", "in", "(published,discarded)")
    .order("created_at", { ascending: true })
    .limit(300);
  if (error) throw error;
  type Img = { original_key: string | null; shot_role: string | null; position: number };
  const drafts = (data ?? []).filter((d) =>
    (d.images as Img[]).some((i) => i.original_key && (i.shot_role === "label" || i.shot_role === "detail")),
  );
  console.log(`${drafts.length} drafts with label/detail; using ${Math.min(n, drafts.length)}`);
  // Spread the sample over the batch instead of taking the first n.
  const step = Math.max(1, Math.floor(drafts.length / n));
  const picked = drafts.filter((_, i) => i % step === 0).slice(0, n);

  const ctx = await loadExtractionContext(db);
  await mkdir(out, { recursive: true });
  const rows: unknown[] = [];
  for (const [k, d] of picked.entries()) {
    const imgs = (d.images as Img[]).filter((i) => i.original_key).sort((a, b) => a.position - b.position);
    const images = await Promise.all(
      imgs.map(async (i) => ({ url: await presignGet(i.original_key!, undefined, 900), role: i.shot_role as never })),
    );
    const labelImg = images.find((i) => i.role === "label") ?? images.find((i) => i.role === "detail");
    if (labelImg) {
      const res = await fetch(labelImg.url);
      await writeFile(path.join(out, `${String(k + 1).padStart(2, "0")}.jpg`), Buffer.from(await res.arrayBuffer()));
    }
    const run = async (fn: typeof current | null) => {
      if (!fn) return null;
      try {
        const r = await fn(openai(), { ...ctx, catalog: [] }, { images }, visionModel());
        return {
          size: r.fields.size ?? null,
          confidence: r.confidence.size ?? null,
          evidence: r.evidence.size,
          warnings: r.warnings.filter((w) => /talla/i.test(w)),
        };
      } catch (e) {
        return { error: String(e) };
      }
    };
    const row = { n: k + 1, draft: d.id, roles: images.map((i) => i.role), before: await run(previous), after: await run(current) };
    console.log(JSON.stringify(row));
    rows.push(row);
  }
  await writeFile(path.join(out, "results.json"), JSON.stringify(rows, null, 2));
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
