/**
 * Compares models on the zoomed size pass only (locate label + 2 reads), on the drafts the
 * full-photo pass struggles with, and counts tokens per model so cost can be priced afterwards.
 * Read-only; spends OpenAI credits.
 *
 *   node --conditions=react-server --import tsx scripts/size-compare-models.ts --env <.env> --models gpt-6-luna,gpt-6.1-terra,gpt-6.2-sol
 */
import { readFile } from "node:fs/promises";
import { config } from "dotenv";
import { createClient } from "@supabase/supabase-js";
import { openai } from "../src/lib/openai";
import { presignGet } from "../src/lib/r2";
import { extractSizeFromZoom } from "../src/lib/catalog/sizeZoom";

const arg = (name: string, fallback: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : fallback;
};
config({ path: arg("env", ".env") });
const models = arg("models", "gpt-6-luna").split(",");
// The hard cases from the 15 truth drafts (+ SE-0029, which only the zoom pass read with luna).
const SKUS = ["SE-0011", "SE-0015", "SE-0027", "SE-0029", "SE-0031", "SE-0033", "SE-0037"];
const db = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_SECRET_KEY!, { auth: { persistSession: false } });

type Img = { original_key: string | null; shot_role: string | null };
type Truth = { sku: string; size: string | null };

async function main() {
  const truth = JSON.parse(await readFile("scripts/fixtures/size-truth.json", "utf8")) as Truth[];
  const bySku = new Map(truth.map((t) => [t.sku, t.size]));
  const { data, error } = await db.schema("staging").from("product_drafts").select("sku, images:draft_images(original_key, shot_role)").in("sku", SKUS);
  if (error) throw error;

  const bytes = new Map<string, Uint8Array>();
  for (const d of data!) {
    const imgs = d.images as Img[];
    const detail = imgs.find((i) => i.shot_role === "label") ?? imgs.find((i) => i.shot_role === "detail");
    if (detail?.original_key) bytes.set(d.sku, new Uint8Array(await (await fetch(await presignGet(detail.original_key, undefined, 900))).arrayBuffer()));
  }

  // Count tokens per model by wrapping the single client the pipeline uses.
  const client = openai();
  const usage = new Map<string, { input: number; output: number; calls: number }>();
  const original = client.chat.completions.create.bind(client.chat.completions);
  (client.chat.completions as unknown as { create: unknown }).create = async (body: { model: string }, ...rest: unknown[]) => {
    const res = (await (original as (...a: unknown[]) => Promise<{ usage?: { prompt_tokens: number; completion_tokens: number } }>)(body, ...rest));
    const u = usage.get(body.model) ?? { input: 0, output: 0, calls: 0 };
    u.input += res.usage?.prompt_tokens ?? 0;
    u.output += res.usage?.completion_tokens ?? 0;
    u.calls += 1;
    usage.set(body.model, u);
    return res;
  };

  const summary: string[] = [];
  for (const model of models) {
    let ok = 0, wrong = 0, missed = 0, emptyOk = 0, invented = 0;
    const lines: string[] = [];
    for (const sku of SKUS) {
      const b = bytes.get(sku);
      if (!b) continue;
      const t0 = Date.now();
      let got: string | null = null;
      let detailTxt = "";
      try {
        const r = await extractSizeFromZoom(client, b, { model });
        got = r.size;
        detailTxt = r.reads.map((x) => `${x.size ?? "-"}@${(x.confidence ?? 0).toFixed(2)}`).join(" ");
      } catch (e) {
        detailTxt = `ERROR ${String(e).slice(0, 80)}`;
      }
      const truthSize = bySku.get(sku) ?? null;
      const verdict = got === truthSize ? (got ? "OK" : "OK-vacía") : got && truthSize ? "MAL" : got ? "INVENTA" : "FALTA";
      if (verdict === "OK") ok++; else if (verdict === "OK-vacía") emptyOk++; else if (verdict === "MAL") wrong++; else if (verdict === "INVENTA") invented++; else missed++;
      lines.push(`  ${sku} verdad=${truthSize ?? "-"} leída=${got ?? "-"} ${verdict} (${detailTxt}) ${((Date.now() - t0) / 1000).toFixed(1)}s`);
    }
    const u = usage.get(model) ?? { input: 0, output: 0, calls: 0 };
    console.log(`\n== ${model} ==\n${lines.join("\n")}`);
    summary.push(`${model}: legibles bien ${ok}/5 | vacías correctas ${emptyOk}/2 | MAL ${wrong} | INVENTA ${invented} | FALTA ${missed} | ${u.calls} llamadas, ${u.input} tokens entrada, ${u.output} salida`);
  }
  console.log(`\n--- RESUMEN ---\n${summary.join("\n")}`);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
