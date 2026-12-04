import { describe, expect, it } from "vitest";
import { BatchManifestSchema, GARMENT_FOLDER_PATTERN, garmentFolderName, shotRoleFromFileName } from "./manifest";

describe("batch folders", () => {
  it("names garment folders with a number and a plain slug", () => {
    expect(garmentFolderName(7, "Polo Ñandú  (negro)")).toBe("007-polo-nandu-negro");
    expect(garmentFolderName(12, "¿?")).toBe("012-prenda");
    expect(garmentFolderName(12, "¿?")).toMatch(GARMENT_FOLDER_PATTERN);
    expect(() => garmentFolderName(1000, "polo")).toThrow();
  });

  it("reads each photo's slot from its file name and keeps the rest unassigned", () => {
    expect(["front.jpg", "BACK.JPG", "detail.jpeg", "label.jpg", "defect.jpg", "extra.jpg", "extra-2.jpg"].map(shotRoleFromFileName))
      .toEqual(["front", "back", "detail", "label", "defect", "extra", "extra"]);
    expect(["IMG_4021.jpg", "front-2.jpg", "front.png", "frontal.jpg"].map(shotRoleFromFileName)).toEqual([null, null, null, null]);
  });
});

describe("manifest.json", () => {
  const manifest = {
    version: 1,
    batch: "2026-12-04-drive",
    createdAt: "2026-12-04T10:00:00-05:00",
    updatedAt: "2026-12-04T15:00:00Z",
    source: { kind: "zip", ref: "ingest/inbox/fotos.zip" },
    photos: [
      {
        sha256: "a".repeat(64), originalName: "IMG_4021.JPG", capturedAt: null, width: 3024, height: 4032, bytes: 2_100_000,
        path: "prendas/001-polo-negro/front.jpg",
        description: { view: "front", garmentType: "polo", mainColor: "negro", brand: null, visibleText: ["BULLS"], features: [] },
        describedWith: { model: "vision-model", at: "2026-12-04T15:00:00Z" },
        error: null,
      },
    ],
    garments: [{ folder: "001-polo-negro", doubts: [] }],
  };

  it("accepts a complete manifest", () => {
    expect(BatchManifestSchema.parse(manifest)).toEqual(manifest);
  });

  it("rejects another version and a badly named garment folder", () => {
    expect(BatchManifestSchema.safeParse({ ...manifest, version: 2 }).success).toBe(false);
    expect(BatchManifestSchema.safeParse({ ...manifest, garments: [{ folder: "polo negro", doubts: [] }] }).success).toBe(false);
  });
});
