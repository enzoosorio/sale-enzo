import { describe, expect, it } from "vitest";
import { guardVisionFields, mergePromotions, mergeVoiceFields, parseSizeLabel, type VoiceMergeInput } from "./aiGuards";
import type { DraftFields } from "./schema";

describe("parseSizeLabel", () => {
  it("reads MD/SM/LG abbreviations", () => {
    expect(parseSizeLabel("MD/M/M")).toBe("M");
    expect(parseSizeLabel("MD")).toBe("M");
    expect(parseSizeLabel("SM")).toBe("S");
    expect(parseSizeLabel("LG")).toBe("L");
  });

  it.each([
    ["M", "M"],
    ["size: l", "L"],
    ["MEN'S M", "M"],
    ["L/G", "L"],
    ["2XL", "XXL"],
    ["X-LARGE", "XL"],
    ["Extra Extra Large", "XXL"],
    ["SMALL", "S"],
    ["US M / CN 175", "M"],
  ])("reads %s as %s", (text, size) => {
    expect(parseSizeLabel(text)).toBe(size);
  });

  it.each([null, "", "32", "M-L", "YOUTH L", "100% poliéster"])("returns null for %s", (text) => {
    expect(parseSizeLabel(text)).toBeNull();
  });
});

describe("guardVisionFields", () => {
  const fields: Partial<DraftFields> = {
    name: "Polo Nike",
    brand: "Nike",
    size: "M",
    gender: "female",
    fit: "slim",
    price: 120,
    compare_at_price: 150,
    condition_score: 9,
  };
  const confidence = { name: 0.6, brand: 0.95, size: 0.95, gender: 0.7, fit: 0.9, price: 0.99, condition_score: 0.99 };
  const base = { fields, confidence, sizeLabelText: "M", hasLabelPhoto: true };

  it("never writes price or condition, however sure the model claims to be", () => {
    const out = guardVisionFields(base);
    expect(out.fields).not.toHaveProperty("price");
    expect(out.fields).not.toHaveProperty("compare_at_price");
    expect(out.fields).not.toHaveProperty("condition_score");
    expect(out.confidence).not.toHaveProperty("price");
  });

  it("keeps a size that matches the label text", () => {
    expect(guardVisionFields(base).fields.size).toBe("M");
  });

  it.each([
    { hasLabelPhoto: false },
    { sizeLabelText: null },
    { sizeLabelText: "L" },
  ])("leaves the size empty without label proof (%o)", (override) => {
    const out = guardVisionFields({ ...base, ...override });
    expect(out.fields).not.toHaveProperty("size");
    expect(out.warnings.join(" ")).toContain("talla M");
  });

  it("drops doubtful strict fields but keeps doubtful free ones", () => {
    const out = guardVisionFields(base);
    expect(out.fields).not.toHaveProperty("gender");
    expect(out.fields.fit).toBe("slim");
    expect(out.fields.name).toBe("Polo Nike");
    expect(out.warnings.join(" ")).toContain('"Femenino", 70 %');
  });

  it("stays quiet about a field that already has a value", () => {
    expect(guardVisionFields({ ...base, current: { gender: "male" } }).warnings).toEqual([]);
  });
});

describe("mergePromotions", () => {
  const promotion = { key: "metadata", value: { team: "Bulls", league: "NBA" }, confidence: 0.9, evidence: "igual a X" };

  it("fills an empty value with the inherited one", () => {
    const out = mergePromotions({ fields: {}, confidence: {}, evidence: {} }, [promotion]);
    expect(out.fields.metadata).toEqual(promotion.value);
    expect(out.confidence.metadata).toBe(0.9);
  });

  it("does not raise the confidence of a value mixed with what the model saw", () => {
    const out = mergePromotions(
      { fields: { metadata: { team: "Lakers" } }, confidence: { metadata: 0.5 }, evidence: { metadata: "frente" } },
      [promotion],
    );
    expect(out.fields.metadata).toEqual({ team: "Lakers", league: "NBA" });
    expect(out.confidence.metadata).toBe(0.5);
    expect(out.evidence.metadata).toBe("frente");
  });

  it("discards a vision value too doubtful to apply instead of boosting it", () => {
    const out = mergePromotions(
      { fields: { metadata: { player: "Durant" } }, confidence: { metadata: 0.2 }, evidence: {} },
      [promotion],
    );
    expect(out.fields.metadata).toEqual(promotion.value);
  });
});

describe("mergeVoiceFields", () => {
  const merge = (input: Partial<VoiceMergeInput>) =>
    mergeVoiceFields({ current: {}, fields: {}, confidence: {}, fieldSource: {}, mentioned: [], ...input });

  it("keeps the owner's value unless the dictation asked to change it", () => {
    const input = { current: { size: "L" as const }, fields: { size: "M" as const }, fieldSource: { size: "user" as const } };
    const kept = merge(input);
    expect(kept.patch).toEqual({});
    expect(kept.warnings.join(" ")).toContain("talla");
    expect(merge({ ...input, mentioned: ["size"] }).patch.size).toBe("M");
  });

  it("does not write values under the suggest threshold, nor their scores", () => {
    const out = merge({ fields: { fit: "slim" }, confidence: { fit: 0.3, brand: 0 } });
    expect(out.patch).toEqual({});
    expect(out.confidence).toEqual({});
  });

  it("writes a doubtful value unmarked so it stays flagged", () => {
    const out = merge({ fields: { fit: "slim" }, confidence: { fit: 0.5 }, fieldSource: { fit: "ai" } });
    expect(out.patch.fit).toBe("slim");
    expect(out.fieldSource.fit).toBeUndefined();
  });

  it("does not confirm an AI value the model merely echoed", () => {
    const out = merge({ current: { fit: "slim" }, fields: { fit: "slim" }, fieldSource: { fit: "ai" } });
    expect(out.patch).toEqual({});
    expect(out.fieldSource.fit).toBe("ai");
  });

  it("leaves also_unisex alone when the dictation says nothing about it", () => {
    expect(merge({ current: { also_unisex: true }, fields: { also_unisex: false } }).patch).toEqual({});
  });

  it("adds metadata keys without replacing the owner's", () => {
    const out = merge({
      current: { metadata: { team: "Bulls" } },
      fields: { metadata: { team: "Lakers", league: "NBA" } },
      fieldSource: { metadata: "user" },
    });
    expect(out.patch.metadata).toEqual({ team: "Bulls", league: "NBA" });
  });

  it("never removes a recorded defect unless the dictation talks about defects", () => {
    const stain = { type: "stain" as const, zone: "pecho", severity: "mild" as const, note: null };
    const hole = { type: "hole" as const, zone: "manga", severity: "minimal" as const, note: null };
    const input = { current: { defects: [stain] }, fields: { defects: [hole] } };
    expect(merge(input).patch.defects).toEqual([stain, hole]);
    expect(merge({ ...input, mentioned: ["defects"] }).patch.defects).toEqual([hole]);
  });

  it("carries the category along with the subcategory, or neither", () => {
    const fields = { subcategory_id: "sub", category_id: "cat" };
    expect(merge({ fields, confidence: { subcategory: 0.9 } }).patch).toEqual(fields);
    expect(merge({ fields, confidence: { subcategory: 0.2 } }).patch).toEqual({});
  });

  it("keeps a grouping the owner chose, and leaves its own proposal revisable", () => {
    const fields = { match_kind: "new_product" as const };
    const owned = merge({ current: { match_kind: "new_item", target_variant_id: "v" }, fields, fieldSource: { match_kind: "user" } });
    expect(owned.patch).toEqual({});
    const proposal = merge({ fields, confidence: { match: 0.9 } });
    expect(proposal.patch.match_kind).toBe("new_product");
    expect(proposal.fieldSource.match_kind).toBeUndefined();
  });
});
