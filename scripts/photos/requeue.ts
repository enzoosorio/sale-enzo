import { config } from "dotenv";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { REPROCESS_PATCH } from "@/lib/capture/photoState";
import { openPhotoAdmin } from "./admin";

const usage = `Pone fotos en la cola de la PC para volver a recortarlas (igual que «Volver a recortar» de la interfaz).
npx tsx scripts/photos/requeue.ts --list [--role detail] [--brand Levi]   (solo lee)
npx tsx scripts/photos/requeue.ts --ids <id,id> [--apply]                 (sin --apply solo muestra lo que haría)`;

async function main() {
  const { values } = parseArgs({
    options: {
      list: { type: "boolean" }, ids: { type: "string" }, apply: { type: "boolean" },
      role: { type: "string" }, brand: { type: "string" }, help: { type: "boolean" },
    },
  });
  if (values.help || (!values.list && !values.ids)) return console.log(usage);
  const mainRoot = dirname(execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { encoding: "utf8" }).trim());
  config({ path: [join(mainRoot, ".env.local"), join(mainRoot, ".env")], quiet: true });

  const client = await openPhotoAdmin();
  const db = client.schema("staging");
  try {
    const select = "id,draft_id,shot_role,status,bg_provider,needs_review,updated_at,original_key,product_drafts!inner(*)";
    if (values.list) {
      let query = db.from("draft_images").select(select).not("original_key", "is", null)
        .not("product_drafts.status", "in", "(published,discarded)");
      if (values.role) query = query.eq("shot_role", values.role);
      const { data, error } = await query.order("draft_id").order("position");
      if (error) throw new Error(error.message);
      for (const r of data as unknown as { id: string; shot_role: string; status: string; bg_provider: string | null; needs_review: boolean; product_drafts: Record<string, string> }[]) {
        const d = r.product_drafts;
        if (values.brand && !`${d.brand}`.toLowerCase().includes(values.brand.toLowerCase())) continue;
        console.log([r.id, d.sku, d.name ?? d.title ?? "", d.brand ?? d.brand_name ?? "", d.main_color_hex ?? "", r.shot_role, r.status, r.bg_provider ?? "web-only", r.needs_review].join(" | "));
      }
      return;
    }

    for (const id of values.ids!.split(",").map((s) => s.trim()).filter(Boolean)) {
      const { data: row, error } = await db.from("draft_images").select(select).eq("id", id).maybeSingle();
      if (error || !row) { console.log(id, "no encontrada", error?.message ?? ""); continue; }
      const r = row as unknown as { status: string; updated_at: string; shot_role: string; product_drafts: { sku: string } };
      console.log(`${id} sku=${r.product_drafts.sku} rol=${r.shot_role} estado=${r.status}`);
      if (!values.apply) continue;
      const { data, error: err } = await db.from("draft_images").update(REPROCESS_PATCH)
        .eq("id", id).eq("updated_at", r.updated_at).select("id").maybeSingle();
      console.log(err ? `  error: ${err.message}` : data ? "  en cola" : "  cambió mientras tanto, no se tocó");
    }
    if (!values.apply) console.log("(sin --apply: no se cambió nada)");
  } finally {
    await client.auth.stopAutoRefresh();
  }
}
main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exitCode = 1; });
