import { describe, expect, it } from "vitest";
import { groupPhotos } from "./groupPhotos";
import type { ManifestPhoto, PhotoDescription } from "./manifest";

/** `index` names the file; `second` is when it was shot, in seconds from the start. */
function photo(
  index: number, view: PhotoDescription["view"], change: Partial<PhotoDescription> = {}, second = index,
): ManifestPhoto {
  const originalName = `IMG_${index}.jpg`;
  return {
    sha256: index.toString(16).padStart(64, "0"),
    originalName, width: 600, height: 800, bytes: 100, path: `sin-asignar/${originalName}`,
    capturedAt: new Date(Date.UTC(2026, 11, 3, 16, 55, second)).toISOString(),
    description: { view, garmentType: "polo", mainColor: "azul", brand: null, features: [], visibleText: [], ...change },
    describedWith: { model: "mock", at: "2026-12-04T12:00:00Z" }, error: null,
  };
}

const names = (draft: ReturnType<typeof groupPhotos>) => draft.groups.map((group) => group.photos);

describe("photo grouping", () => {
  it("uses capture times rather than ZIP order and attaches a detail with physical evidence", () => {
    const front = photo(2, "front", { visibleText: ["Lakers"], brand: "Nike" });
    const detail = photo(4, "detail", { visibleText: ["LAKERS"], brand: "Nike" });
    const back = photo(3, "back");
    const draft = groupPhotos([back, detail, front]);
    expect(draft.groups).toEqual([{ anchor: front, doubts: [], photos: [front, back, detail] }]);
    expect(draft.unassigned.size).toBe(0);
  });

  it("gives each photo to the front shot before it, even between twins", () => {
    const first = photo(1, "front");
    const firstDetail = photo(2, "detail", {}, 20);
    const second = photo(3, "front", {}, 60);
    const secondBack = photo(4, "back", {}, 80);
    const draft = groupPhotos([secondBack, second, firstDetail, first]);
    expect(names(draft)).toEqual([[first, firstDetail], [second, secondBack]]);
    expect(draft.unassigned.size).toBe(0);
  });

  it("trusts the sequence when a close-up reads the color and type differently", () => {
    const front = photo(1, "front", { garmentType: "camiseta de manga corta", mainColor: "gris", brand: "Nike" });
    const detail = photo(2, "detail", { garmentType: "camiseta", mainColor: "azul", brand: "Nike" });
    const back = photo(3, "back", { garmentType: "sudadera", mainColor: "gris claro" });
    expect(names(groupPhotos([front, detail, back]))).toEqual([[front, detail, back]]);
  });

  it("measures the pause from the previous shot, not from the front", () => {
    const front = photo(1, "front");
    const back = photo(2, "back", {}, 100);
    const detail = photo(3, "detail", {}, 200);
    expect(names(groupPhotos([front, back, detail]))).toEqual([[front, back, detail]]);
  });

  it.each([
    ["brand", { brand: "Puma" }],
    ["kind of garment", { garmentType: "pantalón" }],
    ["color family", { mainColor: "rojo" }],
  ])("leaves a photo with another %s pending and stops trusting the order", (_, change) => {
    const front = photo(1, "front", { brand: "Nike" });
    const stranger = photo(2, "detail", change);
    const after = photo(3, "detail");
    const draft = groupPhotos([front, stranger, after]);
    expect(names(draft)).toEqual([[front]]);
    expect([...draft.unassigned.keys()]).toEqual([stranger, after]);
  });

  it("attaches a nearby detail described with a broader garment type when its brand and color agree", () => {
    const front = photo(1, "front", { garmentType: "camiseta de manga larga", brand: "Nike", mainColor: "blanco" });
    const otherFront = photo(4, "front", {
      garmentType: "camiseta de manga larga", brand: "The North Face", mainColor: "gris",
    });
    const detail = photo(3, "detail", { garmentType: "camiseta", brand: "Nike", mainColor: "blanco" }, 101);
    const draft = groupPhotos([otherFront, detail, front]);
    expect(draft.groups.find((group) => group.anchor === front)?.photos).toEqual([front, detail]);
    expect(draft.unassigned.size).toBe(0);
  });

  it("leaves a broader detail outside the capture window unassigned", () => {
    const description = { garmentType: "camiseta de manga larga", brand: "Nike", mainColor: "blanco" };
    const front = photo(1, "front", description);
    const detail = photo(2, "detail", { ...description, garmentType: "camiseta" }, 122);
    const draft = groupPhotos([front, detail]);
    expect(draft.groups[0].photos).toEqual([front]);
    expect(draft.unassigned.get(detail)).toMatch(/rasgos/);
  });

  it.each(["detail", "back"] as const)("keeps a %s shot before two similar fronts pending", (view) => {
    const description = { brand: "Nike" };
    const stray = photo(1, view, description);
    const first = photo(2, "front", description);
    const second = photo(3, "front", description, 90);
    const draft = groupPhotos([second, stray, first]);
    expect(names(draft)).toEqual([[first], [second]]);
    expect(draft.unassigned.get(stray)).toMatch(/gemelas/);
    expect(draft.groups.every((group) => group.doubts.some((note) => note.includes(stray.originalName)))).toBe(true);
  });

  it.each([
    ["a plain back", {}],
    ["a label close-up", { brand: "Nike", visibleText: ["Made in Honduras"] }],
  ])("keeps %s described as a front with its garment", (_, change) => {
    const front = photo(1, "front", { brand: "Nike", visibleText: ["USA"] });
    const take = photo(2, "front", change, 20);
    const detail = photo(3, "detail", {}, 40);
    const draft = groupPhotos([front, take, detail]);
    expect(names(draft)).toEqual([[front, take, detail]]);
    expect(draft.groups[0].doubts).toEqual([expect.stringContaining("otra toma")]);
  });

  it("flags two branded fronts shot back to back instead of merging them", () => {
    const first = photo(1, "front", { brand: "Nike" });
    const second = photo(2, "front", { brand: "Nike" }, 20);
    const draft = groupPhotos([first, second]);
    expect(names(draft)).toEqual([[first], [second]]);
    expect(draft.groups[0].doubts).toContain("Puede ser la misma prenda que IMG_2.jpg.");
    expect(draft.groups[1].doubts).toContain("Puede ser la misma prenda que IMG_1.jpg.");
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
