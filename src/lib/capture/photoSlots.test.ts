import { describe, expect, it } from "vitest";
import type { ShotRole } from "@/lib/catalog/schema";
import { hasRequiredOriginals, MAIN_SLOTS } from "./photoSlots";

const photos = (...roles: (ShotRole | null)[]) => roles.map((shot_role) => ({ shot_role, original_key: `o/${shot_role}` }));

describe("minimum originals", () => {
  it("accepts the front with either the back or a detail", () => {
    expect(hasRequiredOriginals(photos("front", "back"))).toBe(true);
    expect(hasRequiredOriginals(photos("front", "detail"))).toBe(true);
  });

  it("always needs the front, and a second shot of the garment", () => {
    expect(hasRequiredOriginals(photos("back", "detail"))).toBe(false);
    expect(hasRequiredOriginals(photos("front"))).toBe(false);
    expect(hasRequiredOriginals(photos("front", "label", "defect", "extra", null))).toBe(false);
  });

  it("only counts photos whose original is stored", () => {
    expect(hasRequiredOriginals([
      { shot_role: "front", original_key: "front" },
      { shot_role: "back", original_key: null },
      { shot_role: "label", original_key: "label" },
    ])).toBe(false);
  });

  it("shows front, back and detail as the main slots", () => {
    expect(MAIN_SLOTS.map((s) => s.role)).toEqual(["front", "back", "detail"]);
  });
});
