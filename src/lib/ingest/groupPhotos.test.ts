import { describe, expect, it } from "vitest";
import { groupPhotos } from "./groupPhotos";
import type { ManifestPhoto, PhotoDescription } from "./manifest";

function photo(index: number, view: PhotoDescription["view"], change: Partial<PhotoDescription> = {}): ManifestPhoto {
  const originalName = `IMG_${index}.jpg`;
  return {
    sha256: index.toString(16).padStart(64, "0"),
    originalName, width: 600, height: 800, bytes: 100, path: `sin-asignar/${originalName}`,
    capturedAt: `2026-12-03T16:55:${String(index).padStart(2, "0")}Z`,
    description: { view, garmentType: "polo", mainColor: "azul", brand: null, features: [], visibleText: [], ...change },
    describedWith: { model: "mock", at: "2026-12-04T12:00:00Z" }, error: null,
  };
}

describe("photo grouping", () => {
  it("uses capture times rather than ZIP order and attaches a detail with physical evidence", () => {
    const front = photo(2, "front", { visibleText: ["Lakers"], brand: "Nike" });
    const detail = photo(4, "detail", { visibleText: ["LAKERS"], brand: "Nike" });
    const back = photo(3, "back");
    const draft = groupPhotos([back, detail, front]);
    expect(draft.groups).toEqual([{ anchor: front, doubts: [], photos: [front, back, detail] }]);
    expect(draft.unassigned.size).toBe(0);
  });

  it("leaves a tied back unassigned when nearby fronts share all known evidence", () => {
    const first = photo(1, "front");
    const back = photo(2, "back");
    const second = photo(3, "front");
    const draft = groupPhotos([second, back, first]);
    expect(draft.groups.map((group) => group.photos)).toEqual([[first], [second]]);
    expect(draft.unassigned.get(back)).toMatch(/gemelas/);
    expect(draft.groups.every((group) => group.doubts.some((note) => note.includes(back.originalName)))).toBe(true);
  });

  it("asks for a detail even when the front and back are grouped", () => {
    const front = photo(1, "front");
    const back = photo(2, "back");
    const draft = groupPhotos([front, back]);
    expect(draft.groups[0]).toMatchObject({
      photos: [front, back],
      doubts: ["Falta una foto de detalle para el análisis."],
    });
  });

  it("keeps incompatible brands and unclassified photos visible", () => {
    const front = photo(1, "front", { brand: "Adidas" });
    const back = photo(2, "back", { brand: "Nike" });
    const corrupt = { ...photo(3, "detail"), description: null, error: "Archivo dañado." };
    const draft = groupPhotos([front, back, corrupt]);
    expect(draft.unassigned.get(back)).toMatch(/rasgos/);
    expect(draft.unassigned.get(corrupt)).toBe("Archivo dañado.");
    expect(draft.groups[0].doubts).toContain("Falta una foto de detalle para el análisis.");
  });
});
