import { describe, expect, it } from "vitest";
import { CUSTOM_LIMITS, IRON_PRESETS, ironRequestSchema, presetAsCustom, resolveTuning } from "./tuning";

const custom = { limit: 0.8, chromaLow: 0.08, chromaHigh: 0.2, edgeMargin: 10 };

describe("iron tuning", () => {
  it("defaults to the standard preset with no zones", () => {
    const request = ironRequestSchema.parse({});
    expect(request).toEqual({ strength: "standard", zones: [] });
    expect(resolveTuning(request)).toEqual(IRON_PRESETS.standard);
    expect(resolveTuning(ironRequestSchema.parse({ strength: "strong" }))).toEqual(IRON_PRESETS.strong);
  });

  it("turns custom numbers into a tuning", () => {
    expect(resolveTuning(ironRequestSchema.parse({ strength: "custom", custom }))).toEqual({
      limit: 0.8, chromaFade: [0.08, 0.2], edgeMargin: 10,
    });
  });

  it("starts a custom setting from a preset without changing it", () => {
    for (const name of ["standard", "strong"] as const) {
      expect(resolveTuning({ strength: "custom", custom: presetAsCustom(name) })).toEqual(IRON_PRESETS[name]);
      expect(ironRequestSchema.safeParse({ strength: "custom", custom: presetAsCustom(name) }).success).toBe(true);
    }
  });

  it("refuses custom without values and values outside the bounds", () => {
    expect(ironRequestSchema.safeParse({ strength: "custom" }).success).toBe(false);
    const bad = [
      { ...custom, limit: CUSTOM_LIMITS.limit[1] + 0.1 },
      { ...custom, limit: 0.1 },
      { ...custom, chromaLow: 0.3 },
      { ...custom, chromaHigh: 0.5 },
      { ...custom, chromaLow: 0.15, chromaHigh: 0.16 },
      { ...custom, edgeMargin: 0 },
      { ...custom, edgeMargin: 40 },
      { ...custom, edgeMargin: 10.5 },
      { ...custom, limit: Number.NaN },
    ];
    for (const value of bad) expect(ironRequestSchema.safeParse({ strength: "custom", custom: value }).success).toBe(false);
    expect(ironRequestSchema.safeParse({ strength: "extreme" }).success).toBe(false);
  });

  it("accepts a few zones to keep and refuses empty, inverted or too many", () => {
    expect(ironRequestSchema.parse({ zones: [[100, 200, 300, 400]] }).zones).toEqual([[100, 200, 300, 400]]);
    for (const zone of [[100, 100, 100, 200], [300, 100, 200, 200], [0, 0, 1001, 10], [0, -1, 10, 10]]) {
      expect(ironRequestSchema.safeParse({ zones: [zone] }).success).toBe(false);
    }
    expect(ironRequestSchema.safeParse({ zones: Array.from({ length: 21 }, () => [0, 0, 10, 10]) }).success).toBe(false);
  });
});
