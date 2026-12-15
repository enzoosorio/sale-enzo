import { describe, expect, it } from "vitest";
import { diffUsage, estimateCost, formatUsageReport, readUsage, UsageTracker } from "./openaiUsage";

describe("readUsage", () => {
  it("reads Chat Completions usage with cached tokens", () => {
    expect(readUsage({ usage: { prompt_tokens: 1000, completion_tokens: 50, prompt_tokens_details: { cached_tokens: 400 } } })).toEqual({
      input: 1000, cached: 400, cacheWrite: 0, output: 50,
    });
  });
  it("reads Responses API usage and cache writes", () => {
    expect(readUsage({ usage: { input_tokens: 10, output_tokens: 2, input_tokens_details: { cached_tokens: 1, cache_write_tokens: 3 } } })).toEqual({
      input: 10, cached: 1, cacheWrite: 3, output: 2,
    });
  });
  it("returns null without usage (streams, odd responses)", () => {
    expect(readUsage({})).toBeNull();
    expect(readUsage(null)).toBeNull();
  });
});

describe("UsageTracker", () => {
  it("accumulates per model and counts calls", () => {
    const t = new UsageTracker();
    t.record("gpt-6-luna", { input: 100, cached: 10, cacheWrite: 0, output: 5 });
    t.record("gpt-6-luna", { input: 50, cached: 0, cacheWrite: 20, output: 5 });
    t.record("gpt-6.2-sol", { input: 1, cached: 0, cacheWrite: 0, output: 1 });
    expect(t.snapshot()).toEqual([
      { model: "gpt-6-luna", calls: 2, input: 150, cached: 10, cacheWrite: 20, output: 10 },
      { model: "gpt-6.2-sol", calls: 1, input: 1, cached: 0, cacheWrite: 0, output: 1 },
    ]);
    t.reset();
    expect(t.snapshot()).toEqual([]);
  });

  it("diffUsage keeps only what happened between two snapshots", () => {
    const t = new UsageTracker();
    t.record("a", { input: 10, cached: 0, cacheWrite: 0, output: 1 });
    const before = t.snapshot();
    t.record("a", { input: 5, cached: 0, cacheWrite: 0, output: 2 });
    t.record("b", { input: 7, cached: 0, cacheWrite: 0, output: 0 });
    expect(diffUsage(t.snapshot(), before)).toEqual([
      { model: "a", calls: 1, input: 5, cached: 0, cacheWrite: 0, output: 2 },
      { model: "b", calls: 1, input: 7, cached: 0, cacheWrite: 0, output: 0 },
    ]);
  });
});

describe("estimateCost", () => {
  it("matches the measured luna test (34,049 in / 5,381 out = $0.006095)", () => {
    expect(estimateCost({ model: "gpt-6-luna", input: 34049, cached: 0, cacheWrite: 0, output: 5381 })).toBeCloseTo(0.006095, 6);
  });
  it("matches the measured sol test (38,377 in / 987 out = $0.086624)", () => {
    expect(estimateCost({ model: "gpt-6.2-sol", input: 38377, cached: 0, cacheWrite: 0, output: 987 })).toBeCloseTo(0.086624, 6);
  });
  it("bills cached and cache-write tokens at their own rates", () => {
    // luna: 700 fresh * 0.10 + 200 cached * 0.01 + 100 written * 0.125 + 0 out, per 1M
    expect(estimateCost({ model: "gpt-6-luna", input: 1000, cached: 200, cacheWrite: 100, output: 0 })).toBeCloseTo((70 + 2 + 12.5) / 1e6, 10);
  });
  it("accepts dated model ids and returns null for unknown models", () => {
    expect(estimateCost({ model: "gpt-6-luna-2026-12-01", input: 1e6, cached: 0, cacheWrite: 0, output: 0 })).toBeCloseTo(0.1, 6);
    expect(estimateCost({ model: "mystery-1", input: 1, cached: 0, cacheWrite: 0, output: 1 })).toBeNull();
  });
});

describe("formatUsageReport", () => {
  it("prints per-model rows, total and cost per garment, flagging unpriced models", () => {
    const report = formatUsageReport(
      [
        { model: "gpt-6-luna", calls: 2, input: 1_000_000, cached: 0, cacheWrite: 0, output: 0 },
        { model: "mystery-1", calls: 1, input: 5, cached: 0, cacheWrite: 0, output: 5 },
      ],
      4,
    );
    expect(report).toContain("ESTIMADOS");
    expect(report).toContain("gpt-6-luna");
    expect(report).toContain("Total estimado: $0.1000 | por prenda (4): $0.0250");
    expect(report).toContain("Sin precio en la tabla (no suman al total): mystery-1");
  });
  it("says so when nothing was called", () => {
    expect(formatUsageReport([], 3)).toBe("Uso de OpenAI: sin llamadas.");
  });
});
