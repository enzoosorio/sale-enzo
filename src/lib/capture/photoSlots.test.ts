import { describe, expect, it } from "vitest";
import type { ShotRole } from "@/lib/catalog/schema";
import { hasRequiredOriginals, MAIN_SLOTS, OPTIONAL_SLOTS } from "./photoSlots";

const photos = (...roles: (ShotRole | null)[]) => roles.map((shot_role) => ({ shot_role, original_key: `o/${shot_role}` }));

describe("minimum originals", () => {
  it("accepts front and detail, with or without a back photo", () => {
    expect(hasRequiredOriginals(photos("front", "detail"))).toBe(true);
    expect(hasRequiredOriginals(photos("front", "back", "detail"))).toBe(true);
  });

  it("requires both front and detail", () => {
    expect(hasRequiredOriginals(photos("back", "detail"))).toBe(false);
    expect(hasRequiredOriginals(photos("front", "back"))).toBe(false);
    expect(hasRequiredOriginals(photos("front"))).toBe(false);
    expect(hasRequiredOriginals(photos("front", "label", "defect", "extra", null))).toBe(false);
  });

  it("only counts photos whose original is stored", () => {
    expect(hasRequiredOriginals([
      { shot_role: "front", original_key: "front" },
      { shot_role: "detail", original_key: null },
      { shot_role: "label", original_key: "label" },
    ])).toBe(false);
  });

  it("shows front and detail as the main slots and back as optional", () => {
    expect(MAIN_SLOTS.map((s) => s.role)).toEqual(["front", "detail"]);
    expect(OPTIONAL_SLOTS.map((s) => s.role)).toContain("back");
  });
});
