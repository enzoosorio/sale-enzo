import { describe, expect, it, vi } from "vitest";
import { putObject } from "@/lib/r2";
import { readDraft } from "@/lib/staging/readDraft";
import { openPhotoAdmin } from "../../../scripts/photos/admin";
import { readImportPhoto, type ImportGarment } from "../../../scripts/ingest/import-plan";
import { importGarments } from "../../../scripts/ingest/import-apply";
import { sha256 } from "../../../scripts/ingest/photo";

vi.mock("@/lib/catalog/analyzeDraftPhotos", () => ({ analyzeDraftPhotos: vi.fn() }));
vi.mock("@/lib/r2", () => ({ putObject: vi.fn() }));
vi.mock("@/lib/staging/readDraft", () => ({ readDraft: vi.fn() }));
vi.mock("../../../scripts/photos/admin", () => ({ openPhotoAdmin: vi.fn(), requirePhotoEnv: vi.fn() }));
vi.mock("../../../scripts/ingest/import-plan", () => ({ readImportPhoto: vi.fn() }));

describe("Drive import retry", () => {
  it("resumes the same draft and reserves image identity by bytes even if filenames are reordered", async () => {
    const front = Buffer.from("front photo");
    const detail = Buffer.from("detail photo");
    const garment: ImportGarment = {
      folder: "001-polo", fingerprint: "abc".padEnd(64, "0"), status: "pending_review",
      suggestedName: "Polo", canAnalyze: true, issues: [],
      photos: [
        { path: "front.jpg", hash: sha256(front), role: "front", position: 1,
          treatment: "cutout", contentType: "image/jpeg", issue: null },
        { path: "detail.jpg", hash: sha256(detail), role: "detail", position: 2,
          treatment: "web-only", contentType: "image/jpeg", issue: null },
      ],
    };

    type Photo = { id: string; shot_role: "front" | "detail"; position: number; original_key: string | null; status: string };
    let source: { complete: boolean } | undefined;
    let images: Photo[] = [];
    const saveDraft = vi.fn(async ({ source_row }: { source_row: { complete: boolean } }) => {
      source = source_row;
      return { error: null };
    });
    const reservePhotos = vi.fn(async (rows: Photo[]) => {
      images = rows.map((row) => ({ ...row, original_key: null }));
      return { error: null };
    });
    const client = {
      auth: { stopAutoRefresh: vi.fn() },
      schema: () => ({
        from: (table: string) => table === "product_drafts" ? {
          upsert: saveDraft,
          update: ({ source_row }: { source_row: { complete: boolean } }) => ({
            eq: () => ({
              in: async () => {
                source = source_row;
                return { error: null };
              },
            }),
          }),
        } : {
          upsert: reservePhotos,
          update: (patch: Partial<Photo>) => ({
            eq: (_column: string, id: string) => ({
              eq: () => ({
                is: async () => {
                  const image = images.find((row) => row.id === id && !row.original_key);
                  if (image) Object.assign(image, patch);
                  return { error: null };
                },
              }),
            }),
          }),
        },
      }),
    };
    vi.mocked(openPhotoAdmin).mockResolvedValue(client as never);
    vi.mocked(readDraft).mockImplementation(async () =>
      source ? ({ sku: "SE-0001", status: "pending_review", source_row: source, images }) as never : null);
    vi.mocked(readImportPhoto).mockImplementation(async (_root, path) => path === "front.jpg" ? front : detail);
    vi.mocked(putObject).mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("Conexión interrumpida."));

    const first = await importGarments("fixture", "lote", [garment], false);
    expect(first[0]).toMatchObject({ sku: "SE-0001", pendingPhotos: 1 });
    expect(source?.complete).toBe(false);
    expect(images[1]).toMatchObject({ shot_role: "detail", original_key: null, status: "failed" });

    const [firstPhoto, secondPhoto] = garment.photos;
    const retried = {
      ...garment,
      photos: [{ ...secondPhoto, position: 1 }, { ...firstPhoto, position: 2 }],
    };
    const second = await importGarments("fixture", "lote", [retried], false);
    expect(second[0]).toMatchObject({ sku: "SE-0001", pendingPhotos: 0, errors: [] });
    expect(source?.complete).toBe(true);
    expect(saveDraft).toHaveBeenCalledTimes(1);
    expect(reservePhotos).toHaveBeenCalledTimes(1);
    expect(putObject).toHaveBeenCalledTimes(3);
    expect(vi.mocked(putObject).mock.calls[2]).toEqual(vi.mocked(putObject).mock.calls[1]);
    expect(images.map((image) => image.shot_role)).toEqual(["front", "detail"]);
  });
});
