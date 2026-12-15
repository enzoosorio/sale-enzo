/**
 * Writes the sizes the owner approved (dry-run results) into staging drafts.
 *
 *   node --conditions=react-server --import tsx scripts/apply-sizes.ts --env <.env>           # preview
 *   node --conditions=react-server --import tsx scripts/apply-sizes.ts --env <.env> --write   # apply
 *
 * Sources: scripts/fixtures/size-backfill/dry-run.json (action "fill …") and the 15 truth drafts
 * scored OK in scripts/fixtures/size-iterate/v5.json.
 * Rules: only drafts whose size is empty and whose size was not typed by the owner; never
 * overwrites; optimistic lock on updated_at; a backup of what changed goes to size-apply-log.json.
 * Nothing is published and no other field is touched except provenance/confidence/missing_fields of size.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { config } from "dotenv";
import { createClient } from "@supabase/supabase-js";
import { computeMissingFields, SIZES } from "../src/lib/catalog/schema";

const arg = (name: string, fallback: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : fallback;
};
config({ path: arg("env", ".env") });
const write = process.argv.includes("--write");
const db = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_SECRET_KEY!, { auth: { persistSession: false } });

type Read = { confidence?: number };
type Plan = { draft: string; sku: string; size: string; confidence: number };

const minConf = (reads: Read[]) => Math.min(...reads.filter((r) => r.confidence !== undefined).map((r) => r.confidence as number));
const plans = new Map<string, Plan>();

for (const r of JSON.parse(readFileSync("scripts/fixtures/size-backfill/dry-run.json", "utf8"))) {
  if (typeof r.action === "string" && r.action.startsWith("fill") && r.new) plans.set(r.draft, { draft: r.draft, sku: r.sku, size: r.new, confidence: minConf(r.reads) });
}
const truth = JSON.parse(readFileSync("scripts/fixtures/size-truth.json", "utf8")) as Array<{ draft: string; sku: string }>;
for (const [i, r] of (JSON.parse(readFileSync("scripts/fixtures/size-iterate/v5.json", "utf8")) as Array<{ verdict: string; got: string; reads: Read[] }>).entries()) {
  if (r.verdict === "OK" && r.got) plans.set(truth[i].draft, { draft: truth[i].draft, sku: truth[i].sku, size: r.got, confidence: minConf(r.reads) });
}

async function main() {
  const log: unknown[] = [];
  let applied = 0;
  for (const p of plans.values()) {
    if (!(SIZES as readonly string[]).includes(p.size)) { console.log(`${p.sku}: talla fuera de lista, omitida`); continue; }
    const { data: row, error } = await db.schema("staging").from("product_drafts").select("*").eq("id", p.draft).single();
    if (error || !row) { console.log(`${p.sku}: no se pudo leer (${error?.message})`); continue; }
    const source = (row.field_source as Record<string, string> | null) ?? {};
    if (row.size || source.size === "user" || ["published", "discarded"].includes(row.status)) {
      console.log(`${p.sku}: se conserva (talla=${row.size ?? "vacía"}, origen=${source.size ?? "-"}, estado=${row.status})`);
      continue;
    }
    const patch = {
      size: p.size,
      field_source: { ...source, size: "ai" },
      field_confidence: { ...((row.field_confidence as Record<string, number> | null) ?? {}), size: p.confidence },
      missing_fields: computeMissingFields({ ...row, size: p.size }),
    };
    console.log(`${p.sku}: vacía → ${p.size} (conf ${p.confidence}) | falta: ${(patch.missing_fields as string[]).join(", ") || "nada"}`);
    log.push({ sku: p.sku, draft: p.draft, before: { size: row.size, field_source: row.field_source, field_confidence: row.field_confidence, missing_fields: row.missing_fields }, after: patch });
    if (!write) continue;
    const { data: updated, error: e2 } = await db.schema("staging").from("product_drafts").update(patch).eq("id", p.draft).eq("updated_at", row.updated_at).is("size", null).select("id");
    if (e2 || !updated?.length) console.log(`  ✗ no escrita (${e2?.message ?? "otro cambio ganó la carrera"})`);
    else applied++;
  }
  if (write) writeFileSync("scripts/fixtures/size-backfill/size-apply-log.json", JSON.stringify(log, null, 2));
  console.log(write ? `\nEscritas: ${applied} de ${plans.size}` : `\nVista previa: ${log.length} escrituras de ${plans.size}. Usa --write para aplicar.`);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
