import { describe, expect, it } from "vitest";
import { ironAttemptsLeft, ironBlockReason, MAX_IRON_GENERATIONS, STALE_PENDING_MS } from "./rules";

const now = Date.parse("2026-10-12T12:00:00Z");
const image = (over: Partial<Parameters<typeof ironBlockReason>[0]> = {}) => ({
  shot_role: "front" as const,
  status: "done" as const,
  original_key: "originals/polos/SE-0001/1.jpg",
  cutout_quality: null,
  ironed_status: "none" as const,
  ironed_version: 0,
  iron_attempts_base: 0,
  updated_at: new Date(now - 1000).toISOString(),
  ...over,
});

describe("ironBlockReason", () => {
  it("allows a finished, non-defect photo", () => {
    expect(ironBlockReason(image(), now)).toBeNull();
    expect(ironBlockReason(image({ shot_role: null, ironed_status: "rejected", ironed_version: 1 }), now)).toBeNull();
  });

  it("never irons defect photos", () => {
    expect(ironBlockReason(image({ shot_role: "defect" }), now)).toMatch(/defectos/);
  });

  it("never irons logo or label close-ups", () => {
    for (const shot_role of ["detail", "label"] as const) {
      expect(ironBlockReason(image({ shot_role }), now)).toMatch(/tal cual/);
    }
  });

  it("asks to go back to the cutout, or to redo a failed one, before generating", () => {
    expect(ironBlockReason(image({ ironed_status: "accepted", ironed_version: 1 }), now)).toMatch(/Vuelve al recorte/);
    const cutout_quality = { verdict: "failed", reasons: [], coverage: 0, bboxRatio: 0, edgeTouch: 0, softAlphaRatio: 0, components: 0, strayShare: 0 } as const;
    expect(ironBlockReason(image({ cutout_quality: { ...cutout_quality, reasons: [] } }), now)).toMatch(/Rehaz el recorte/);
  });

  it("needs a processed photo", () => {
    expect(ironBlockReason(image({ status: "processing" }), now)).toMatch(/procesarse/);
    expect(ironBlockReason(image({ original_key: null }), now)).toMatch(/procesarse/);
  });

  it("blocks while running, but not once the attempt is stale", () => {
    expect(ironBlockReason(image({ ironed_status: "pending", ironed_version: 1 }), now)).toMatch(/Ya se está planchando/);
    const stale = new Date(now - STALE_PENDING_MS - 1).toISOString();
    expect(ironBlockReason(image({ ironed_status: "pending", ironed_version: 1, updated_at: stale }), now)).toBeNull();
  });

  it("caps paid generations at 3", () => {
    expect(MAX_IRON_GENERATIONS).toBe(3);
    expect(ironBlockReason(image({ ironed_version: 2 }), now)).toBeNull();
    expect(ironBlockReason(image({ ironed_version: 3 }), now)).toMatch(/generaciones/);
  });

  it("counts only the attempts since the last reset, while the version keeps growing", () => {
    expect(ironBlockReason(image({ ironed_version: 3, iron_attempts_base: 3 }), now)).toBeNull();
    expect(ironAttemptsLeft(image({ ironed_version: 3, iron_attempts_base: 3 }))).toBe(3);
    expect(ironAttemptsLeft(image({ ironed_version: 5, iron_attempts_base: 3 }))).toBe(1);
    expect(ironBlockReason(image({ ironed_version: 6, iron_attempts_base: 3 }), now)).toMatch(/generaciones/);
  });
});
