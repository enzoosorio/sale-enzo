import { describe, expect, it } from "vitest";
import { isUnprocessed, needsReprocessing, photoTreatment, unprocessedLabel } from "./photoState";

const done = { original_key: "originals/polos/SE-0001/1.jpg", status: "done" as const };
const cut = { ...done, bg_provider: "local" as const, shot_role: "front" as const };
const webOnly = { ...done, bg_provider: null, shot_role: "detail" as const };

describe("photo processing contract", () => {
  it("cuts out garment shots and only optimizes close-ups", () => {
    expect(["front", "back", "extra", null].map((r) => photoTreatment(r as never))).toEqual(["cutout", "cutout", "cutout", "cutout"]);
    expect(["detail", "label", "defect"].map((r) => photoTreatment(r as never))).toEqual(["web-only", "web-only", "web-only"]);
  });

  it("counts a stored original as unprocessed until it is done", () => {
    expect(isUnprocessed({ original_key: "o", status: "pending" })).toBe(true);
    expect(isUnprocessed({ original_key: "o", status: "failed" })).toBe(true);
    expect(isUnprocessed({ original_key: "o", status: "done" })).toBe(false);
    expect(isUnprocessed({ original_key: null, status: "pending" })).toBe(false);
  });

  it("names the pending state after the treatment", () => {
    expect(unprocessedLabel({ status: "pending", shot_role: "front" })).toBe("Recorte pendiente");
    expect(unprocessedLabel({ status: "pending", shot_role: "label" })).toBe("Optimización pendiente");
  });

  it("sends a photo back only when its new slot needs the other treatment", () => {
    expect(needsReprocessing(cut, "back")).toBe(false);
    expect(needsReprocessing(cut, "detail")).toBe(true);
    expect(needsReprocessing(webOnly, "front")).toBe(true);
    expect(needsReprocessing(webOnly, "defect")).toBe(false);
    // Unassigning keeps whatever was made: a displaced close-up is never cut out.
    expect(needsReprocessing(webOnly, null)).toBe(false);
  });

  it("invalidates a run in flight when the treatment changes, and leaves waiting photos alone", () => {
    const running = { ...cut, status: "processing" as const, bg_provider: null };
    expect(needsReprocessing(running, "detail")).toBe(true);
    expect(needsReprocessing(running, "back")).toBe(false);
    expect(needsReprocessing({ ...cut, status: "pending" }, "detail")).toBe(false);
    expect(needsReprocessing({ ...cut, original_key: null }, "detail")).toBe(false);
  });
});
