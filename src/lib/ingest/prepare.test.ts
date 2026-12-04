import { mkdtemp, mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import sharp from "sharp";
import { afterEach, expect, it, vi } from "vitest";
import { arrangeBatch } from "../../../scripts/ingest/arrange";
import { describeBatch } from "../../../scripts/ingest/describe";
import { batchSource } from "../../../scripts/ingest/source";
import { inventoryBatch, loadManifest, readBatchLayout } from "../../../scripts/ingest/workspace";

const { parse } = vi.hoisted(() => ({ parse: vi.fn() }));
vi.mock("openai", () => ({
  default: class {
    static APIError = class extends Error {};
    responses = { parse };
  },
}));

const scratch: string[] = [];
afterEach(async () => {
  vi.resetAllMocks();
  vi.unstubAllEnvs();
  for (const folder of scratch.splice(0)) {
    if (dirname(resolve(folder)) === resolve(tmpdir())) await rm(folder, { recursive: true, force: true });
  }
});

it("inventories, reuses descriptions, groups once, and respects a folder move", async () => {
  const base = await mkdtemp(join(tmpdir(), "sale-ingest-"));
  scratch.push(base);
  const source = join(base, "originales");
  const root = join(base, "lote");
  await mkdir(source);
  const sourceStat = await stat(source);
  const image = await sharp({ create: { width: 128, height: 160, channels: 3, background: "blue" } }).png().toBuffer();
  const other = await sharp({ create: { width: 128, height: 160, channels: 3, background: "navy" } }).png().toBuffer();
  await writeFile(join(source, "IMG_1.png"), image);
  await writeFile(join(source, "IMG_2.png"), other);
  await writeFile(join(source, "IMG_3.png"), other);

  const manifest = await inventoryBatch(base, "lote", source, batchSource(source, sourceStat));
  expect(manifest.photos).toHaveLength(3);
  expect(manifest.photos[0]).toMatchObject({ width: 128, height: 160, originalName: "IMG_1.png" });
  expect(manifest.photos[1].sha256).toBe(manifest.photos[2].sha256);
  const layout = await readBatchLayout(root, manifest);
  vi.stubEnv("OPENAI_API_KEY", "mock-key");
  const result = { garmentType: "polo", mainColor: "azul", brand: null, features: [], visibleText: [] };
  parse.mockResolvedValueOnce({ output_parsed: { ...result, view: "front" } })
    .mockResolvedValueOnce({ output_parsed: { ...result, view: "back" } });
  expect(await describeBatch(root, manifest, layout, 2)).toBe(2);
  expect(parse).toHaveBeenCalledTimes(2);
  expect(await describeBatch(root, manifest, layout, 2)).toBe(0);
  expect(parse.mock.calls[0][0]).toMatchObject({ store: false, max_output_tokens: 900 });
  expect((await loadManifest(root))?.photos[2].description?.view).toBe("back");

  await arrangeBatch(root, manifest, layout);
  const moved = "prendas/001-polo-azul/detalle-revisado.jpg";
  await rename(join(root, "prendas/001-polo-azul/back.jpg"), join(root, moved));
  const revised = await readBatchLayout(root, manifest);
  await arrangeBatch(root, manifest, revised);
  expect([...revised.locations.values()]).toContain(moved);
  expect(revised.locations.size).toBe(3);
  expect(await readFile(join(root, moved))).not.toHaveLength(0);
});
