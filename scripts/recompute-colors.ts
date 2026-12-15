import { config } from "dotenv";
import { readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import sharp from "sharp";
import { parseColorBackup, sameColors } from "@/lib/capture/colorBackup";
import { dominantColors } from "@/lib/capture/palette";
import { openPhotoAdmin } from "./photos/admin";

const usage = `npm run colors:recompute -- --env-file <ruta/.env> [--from SE-0011] [--report <archivo.html>]
  Solo prueba (por defecto): lee, calcula y muestra antes/después. NO escribe.
npm run colors:recompute -- --env-file <ruta/.env> --apply --sku SE-0011,SE-0012
npm run colors:recompute -- --env-file <ruta/.env> --apply --all
  Escribe solo main_color_hex y secondary_colors. Salta los borradores cuyo
  field_source los marca como puestos por el usuario, y los cerrados.
  --backup <archivo.json> guarda antes de cada escritura los colores previos por SKU.
npm run colors:recompute -- --env-file <ruta/.env> --restore <respaldo.json> [--apply]
  Devuelve main_color_hex y secondary_colors a lo guardado en el respaldo.
  Solo prueba por defecto; con --apply escribe. Solo esos dos campos.`;

interface Row {
  id: string;
  sku: string;
  name: string | null;
  status: string;
  main_color_hex: string | null;
  secondary_colors: string[] | null;
  field_source: Record<string, string> | null;
  images: { is_main: boolean; cutout_web_key: string | null; status: string }[];
}

const swatches = (colors: (string | null)[]) =>
  colors.filter(Boolean).map((c) => `<span class="s" style="background:${c}" title="${c}"></span>`).join("");

async function restore(file: string, apply: boolean) {
  const backup = parseColorBackup(await readFile(file, "utf8"));
  const client = await openPhotoAdmin();
  try {
    const db = client.schema("staging");
    const { data, error } = await db.from("product_drafts").select("id, sku, main_color_hex, secondary_colors").in("sku", Object.keys(backup));
    if (error) throw new Error(error.message);
    let changed = 0;
    for (const [sku, entry] of Object.entries(backup)) {
      const row = (data ?? []).find((r) => r.sku === sku && r.id === entry.id);
      if (!row) { console.log(`${sku}: no está en la base, se omite`); continue; }
      if (sameColors(row, entry)) { console.log(`${sku}: ya coincide`); continue; }
      console.log(`${sku}: ${[row.main_color_hex, ...(row.secondary_colors ?? [])].join(" ")} -> ${[entry.main_color_hex, ...(entry.secondary_colors ?? [])].join(" ")}`);
      if (apply) {
        const { error: writeError } = await db.from("product_drafts").update({ main_color_hex: entry.main_color_hex, secondary_colors: entry.secondary_colors ?? [] }).eq("id", entry.id);
        if (writeError) throw new Error(`${sku}: ${writeError.message}`);
      }
      changed++;
    }
    console.log(apply ? `Restaurados: ${changed}.` : `Prueba: ${changed} cambiarían. No se escribió nada.`);
  } finally {
    await client.auth.stopAutoRefresh();
  }
}

async function main() {
  const { values } = parseArgs({
    options: {
      help: { type: "boolean" }, "env-file": { type: "string" }, from: { type: "string", default: "SE-0011" },
      apply: { type: "boolean" }, backup: { type: "string" }, restore: { type: "string" }, all: { type: "boolean" }, sku: { type: "string" }, report: { type: "string" },
    },
  });
  if (values.help) return console.log(usage);
  if (values["env-file"]) config({ path: values["env-file"] });
  if (values.restore) return restore(values.restore, !!values.apply);
  const base = (process.env.NEXT_PUBLIC_R2_PUBLIC_BASE_URL ?? "").replace(/\/$/, "");
  if (!base) throw new Error("Falta NEXT_PUBLIC_R2_PUBLIC_BASE_URL.");
  if (values.apply && !values.all && !values.sku) throw new Error("--apply necesita --sku <lista> o --all.");
  const only = values.sku ? new Set(values.sku.split(",").map((s) => s.trim().toUpperCase())) : null;

  const client = await openPhotoAdmin();
  try {
    const db = client.schema("staging");
    const { data, error } = await db
      .from("product_drafts")
      .select("id, sku, name, status, main_color_hex, secondary_colors, field_source, images:draft_images(is_main, cutout_web_key, status)")
      .gte("sku", values.from!)
      .order("sku");
    if (error) throw new Error(error.message);

    const report: string[] = [];
    let wrote = 0, skipped = 0;
    const saved: Record<string, { id: string; main_color_hex: string | null; secondary_colors: string[] | null }> = {};
    const planned: Record<string, string[]> = {};
    for (const row of (data ?? []) as unknown as Row[]) {
      if (only && !only.has(row.sku)) continue;
      const before = [row.main_color_hex, ...(row.secondary_colors ?? [])];
      const label = `${row.sku} ${row.name ?? ""}`.trim();
      const owned = row.field_source?.main_color_hex === "user" || row.field_source?.secondary_colors === "user";
      const main = row.images.find((i) => i.is_main && i.status === "done" && i.cutout_web_key);
      let note = "";
      let after: string[] = [];
      if (row.status === "published" || row.status === "discarded") note = `cerrado (${row.status})`;
      else if (owned) note = "colores puestos por el usuario: se respetan";
      else if (!main) note = "sin foto principal procesada";
      else {
        const res = await fetch(`${base}/${main.cutout_web_key}`);
        if (!res.ok) note = `foto no disponible (${res.status})`;
        else {
          const { data: px, info } = await sharp(Buffer.from(await res.arrayBuffer()))
            .resize(128, 128, { fit: "inside" }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
          after = dominantColors(new Uint8ClampedArray(px), info.width);
          if (after.length === 0) note = "sin píxeles opacos";
        }
      }
      if (after.length === 0) skipped++;
      if (after.length > 0 && values.apply) {
        saved[row.sku] = { id: row.id, main_color_hex: row.main_color_hex, secondary_colors: row.secondary_colors };
        if (values.backup) await writeFile(values.backup, JSON.stringify(saved, null, 2));
        planned[row.sku] = after;
        const { error: writeError } = await db
          .from("product_drafts")
          .update({ main_color_hex: after[0], secondary_colors: after.slice(1, 4) })
          .eq("id", row.id);
        note = writeError ? `ERROR al escribir: ${writeError.message}` : "escrito";
        if (!writeError) wrote++;
      } else if (after.length > 0) note = "solo prueba";
      console.log(`${label.padEnd(60)} antes ${before.filter(Boolean).join(" ") || "-"} | después ${after.join(" ") || "-"} | ${note}`);
      report.push(`<tr><td>${label}</td><td>${swatches(before)}<br><small>${before.filter(Boolean).join(" ")}</small></td><td>${swatches(after)}<br><small>${after.join(" ")}</small></td><td>${note}</td></tr>`);
    }
    if (values.apply) {
      // Read back: every written draft must now hold exactly the computed colors.
      const { data: now } = await db.from("product_drafts").select("sku, main_color_hex, secondary_colors").in("sku", Object.keys(planned));
      const bad = (now ?? []).filter((r) => { const want = planned[r.sku as string]; return r.main_color_hex !== want[0] || (r.secondary_colors ?? []).join() !== want.slice(1, 4).join(); });
      console.log(`Verificación: ${(now ?? []).length - bad.length}/${Object.keys(planned).length} coinciden${bad.length ? `; difieren: ${bad.map((r) => r.sku).join(", ")}` : ""}. Saltados: ${skipped}.`);
    }
    const file = values.report ?? join(tmpdir(), "colors-before-after.html");
    await writeFile(file, `<meta charset="utf-8"><style>body{font:14px sans-serif}td{padding:6px 12px;border-bottom:1px solid #ddd}.s{display:inline-block;width:28px;height:28px;border-radius:50%;border:1px solid #bbb;margin-right:4px}</style><table><tr><th>Prenda</th><th>Antes</th><th>Después</th><th>Estado</th></tr>${report.join("")}</table>`);
    console.log(`\n${values.apply ? `Escritos: ${wrote}.` : "Prueba: no se escribió nada."} Hoja: ${file}`);
  } finally {
    await client.auth.stopAutoRefresh();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
