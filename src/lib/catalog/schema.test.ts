import { describe, expect, it } from "vitest";
import {
  computeMissingFields,
  computePendingFields,
  withoutRetiredRequirements,
  conditionLabel,
  ConditionScoreSchema,
  DraftFieldsSchema,
  EMPTY_DRAFT_FIELDS,
  REQUIRED_FIELDS,
} from "./schema";

describe("DraftFieldsSchema", () => {
  it("accepts the empty draft", () => {
    expect(DraftFieldsSchema.parse(EMPTY_DRAFT_FIELDS)).toEqual(EMPTY_DRAFT_FIELDS);
  });

  it("rejects values outside closed enums", () => {
    expect(DraftFieldsSchema.safeParse({ ...EMPTY_DRAFT_FIELDS, gender: "Male unisex" }).success).toBe(false);
    expect(DraftFieldsSchema.safeParse({ ...EMPTY_DRAFT_FIELDS, size: "XXXXL" }).success).toBe(false);
    expect(
      DraftFieldsSchema.safeParse({ ...EMPTY_DRAFT_FIELDS, metadata: { color: "red" } }).success,
    ).toBe(false);
  });

  it("condition uses 0.5 steps", () => {
    expect(ConditionScoreSchema.safeParse(8.5).success).toBe(true);
    expect(ConditionScoreSchema.safeParse(8.3).success).toBe(false);
  });

  it("conditionLabel matches database CHECK values", () => {
    expect(conditionLabel(10)).toBe("new");
    expect(conditionLabel(9.5)).toBe("like-new");
    expect(conditionLabel(9)).toBe("like-new");
    expect(conditionLabel(8)).toBe("used");
    expect(conditionLabel(6)).toBe("worn");
  });
});

describe("computeMissingFields", () => {
  it("lists exactly the required fields on an empty draft", () => {
    expect(computeMissingFields(EMPTY_DRAFT_FIELDS)).toEqual([...REQUIRED_FIELDS]);
  });

  it("blocks on brand and size, but not on gender, fit or details", () => {
    expect(REQUIRED_FIELDS).toEqual(expect.arrayContaining(["brand", "size"]));
    for (const key of ["gender", "fit", "metadata"]) expect(computeMissingFields(EMPTY_DRAFT_FIELDS)).not.toContain(key);
  });

  it("asks for the optional gaps without blocking, the note only when there are defects", () => {
    expect(computePendingFields(EMPTY_DRAFT_FIELDS)).toEqual(["gender", "fit", "metadata"]);
    const stain = { type: "stain" as const, zone: "pecho", severity: "mild" as const, note: null };
    expect(computePendingFields({ ...EMPTY_DRAFT_FIELDS, defects: [stain] })).toContain("condition_note");
  });

  it("cleans retired requirements out of lists saved earlier", () => {
    expect(withoutRetiredRequirements(["brand", "gender", "fit", "metadata", "price"])).toEqual(["brand", "price"]);
  });

  it("requires a target for variant/item matches", () => {
    const d = { ...EMPTY_DRAFT_FIELDS, match_kind: "new_variant" as const };
    expect(computeMissingFields(d)).toContain("target_product_id");
  });
});
