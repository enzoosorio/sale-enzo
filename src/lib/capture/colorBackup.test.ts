import { describe, expect, it } from "vitest";
import { parseColorBackup, sameColors } from "./colorBackup";

describe("parseColorBackup", () => {
  it("accepts a backup keyed by SKU", () => {
    const backup = parseColorBackup(JSON.stringify({ "SE-0011": { id: "a", main_color_hex: "#d9cfcb", secondary_colors: ["#cabfb7"] } }));
    expect(backup["SE-0011"].id).toBe("a");
  });

  it("accepts drafts that had no colors", () => {
    expect(() => parseColorBackup(JSON.stringify({ "SE-0050": { id: "b", main_color_hex: null, secondary_colors: null } }))).not.toThrow();
  });

  it("rejects bad shapes and bad colors before anything is written", () => {
    expect(() => parseColorBackup("[]")).toThrow();
    expect(() => parseColorBackup(JSON.stringify({ x: { id: "a", main_color_hex: "red", secondary_colors: [] } }))).toThrow(/x/);
    expect(() => parseColorBackup(JSON.stringify({ x: { main_color_hex: "#ffffff", secondary_colors: [] } }))).toThrow();
  });
});

describe("sameColors", () => {
  const entry = { id: "a", main_color_hex: "#111111", secondary_colors: ["#222222"] };
  it("compares main and secondary colors", () => {
    expect(sameColors({ main_color_hex: "#111111", secondary_colors: ["#222222"] }, entry)).toBe(true);
    expect(sameColors({ main_color_hex: "#111111", secondary_colors: [] }, entry)).toBe(false);
    expect(sameColors({ main_color_hex: "#111111", secondary_colors: null }, { ...entry, secondary_colors: null })).toBe(true);
  });
});
