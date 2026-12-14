import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { planImport } from "../../../scripts/ingest/import-plan";

let root: string;
const garment = "001-nike";

async function fixture() {
  root = await mkdtemp(join(tmpdir(), "sale-enzo-import-"));
  const target = join(root, "prendas", garment);
  await mkdir(target, { recursive: true });
  await mkdir(join(root, "sin-asignar"));
  const now = "2026-12-06T00:00:00Z";
  await writeFile(join(root, "manifest.json"), JSON.stringify({
    version: 1, batch: "piloto", createdAt: now, updatedAt: now,
    source: { kind: "folder", ref: root }, photos: [], garments: [],
  }));
  return target;
}

afterEach(async () => {
  if (root) await rm(root, { recursive: true, force: true });
});

describe("Drive import plan", () => {
  it("uses current folders, preserves unassigned photos, and needs front plus detail", async () => {
    const target = await fixture();
    await writeFile(join(target, "front.jpg"), "a");
    await writeFile(join(target, "back.jpg"), "b");
    await writeFile(join(target, "uncropped-view.jpg"), "c");
    await writeFile(join(root, "sin-asignar", "unresolved.jpg"), "d");

    const first = await planImport(root);
    expect(first.unassigned).toBe(1);
    expect(first.garments[0]).toMatchObject({
      folder: garment, status: "pending_review", canAnalyze: false,
      issues: ["Falta una foto de detalle para analizar."],
      photos: [
        { role: "front", treatment: "cutout" },
        { role: "back", treatment: "cutout" },
        { role: null, treatment: "cutout" },
      ],
    });
    await rename(join(target, "back.jpg"), join(target, "detail.jpg"));

    const repeated = await planImport(root, [garment]);
    expect(repeated.garments[0]).toMatchObject({
      fingerprint: first.garments[0].fingerprint, canAnalyze: true, issues: [],
      photos: [
        { role: "front", treatment: "cutout" },
        { role: "detail", treatment: "web-only" },
        { role: null, treatment: "cutout" },
      ],
    });
  });
});
