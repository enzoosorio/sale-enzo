import { describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import type OpenAI from "openai";

vi.mock("./visionExtract", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./visionExtract")>()),
  extractSizeConsensus: vi.fn(),
}));

import { extractSizeConsensus } from "./visionExtract";
import { cropLabel, extractSize, extractSizeFromZoom, locateLabel, zoomTiles } from "./sizeZoom";
import type { ExtractionContext } from "./extract";

const photo = () => sharp({ create: { width: 600, height: 800, channels: 3, background: "#888" } }).jpeg().toBuffer();
const reply = (json: unknown) => ({ choices: [{ message: { content: JSON.stringify(json) } }] });
const fakeOpenAI = (...replies: unknown[]) => {
  const create = vi.fn();
  for (const r of replies) create.mockResolvedValueOnce(reply(r));
  return { client: { chat: { completions: { create } } } as unknown as OpenAI, create };
};
const box = { found: true, x0: 0.3, y0: 0.2, x1: 0.7, y1: 0.5 };
const read = (size: string | null, confidence: number, label = size) => ({ size, label_text: label, confidence, evidence: "ev" });

describe("zoomTiles", () => {
  it("covers the photo with 2x3 enlarged overlapping tiles", async () => {
    const tiles = await zoomTiles(await photo());
    expect(tiles).toHaveLength(6);
    expect((await sharp(tiles[0]).metadata()).width).toBe(1280);
  });
});

describe("cropLabel", () => {
  it("crops around the box with padding and enlarges within 1400px", async () => {
    const out = await sharp(await cropLabel(await photo(), { x0: 0.3, y0: 0.2, x1: 0.7, y1: 0.5 })).metadata();
    expect(out.format).toBe("jpeg");
    expect(Math.max(out.width!, out.height!)).toBe(1400);
  });
});

describe("locateLabel", () => {
  it("returns the box, or null when not found or out of range", async () => {
    expect(await locateLabel(fakeOpenAI(box).client, "data:x", "m")).toEqual(box);
    expect(await locateLabel(fakeOpenAI({ ...box, found: false }).client, "data:x", "m")).toBeNull();
    expect(await locateLabel(fakeOpenAI({ ...box, x1: 1.4 }).client, "data:x", "m")).toBeNull();
  });
});

describe("extractSizeFromZoom", () => {
  it("accepts a size only when both reads agree, are >= 0.9 and the label text proves it", async () => {
    const { client } = fakeOpenAI(box, read("L", 0.99, "L / G"), read("L", 0.95, "L"));
    expect(await extractSizeFromZoom(client, await photo(), { model: "m" })).toMatchObject({ size: "L", status: "agreed" });
  });

  it("drops it when confidence is under 0.9, reads disagree, or the text does not prove it", async () => {
    for (const reads of [
      [read("L", 0.72), read("L", 0.74)],
      [read("L", 0.99), read("M", 0.99)],
      [read("M", 0.99, "XL"), read("M", 0.99, "XL")], // "XL" text does not prove M
    ]) {
      const { client } = fakeOpenAI(box, ...reads);
      expect((await extractSizeFromZoom(client, await photo(), { model: "m" })).size).toBeNull();
    }
  });

  it("reports empty when no read finds anything", async () => {
    const { client } = fakeOpenAI(box, read(null, 0, null), read(null, 0, null));
    expect(await extractSizeFromZoom(client, await photo(), { model: "m" })).toMatchObject({ size: null, status: "empty" });
  });
});

describe("extractSize", () => {
  const ctx = {} as ExtractionContext;
  const consensus = vi.mocked(extractSizeConsensus);

  it("keeps the full-photo size and never loads the detail photo", async () => {
    consensus.mockResolvedValueOnce({ size: "M", status: "agreed", reads: [{ size: "M", evidence: "", confidence: 0.99 }] });
    const loadDetail = vi.fn();
    expect(await extractSize(fakeOpenAI().client, ctx, [], loadDetail)).toMatchObject({ size: "M", via: "full" });
    expect(loadDetail).not.toHaveBeenCalled();
  });

  it("falls back to the zoom pass when the full read is empty", async () => {
    consensus.mockResolvedValueOnce({ size: null, status: "empty", reads: [{ size: null, evidence: "", confidence: 0 }] });
    const { client } = fakeOpenAI(box, read("L", 0.99), read("L", 0.99));
    const result = await extractSize(client, ctx, [], async () => new Uint8Array(await photo()));
    expect(result).toMatchObject({ size: "L", via: "zoom" });
  });

  it("stays empty without a detail photo", async () => {
    consensus.mockResolvedValueOnce({ size: null, status: "empty", reads: [] });
    expect(await extractSize(fakeOpenAI().client, ctx, [], async () => null)).toMatchObject({ size: null, via: "full" });
  });
});
