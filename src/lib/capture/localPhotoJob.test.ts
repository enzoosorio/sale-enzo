import { describe, expect, it, vi } from "vitest";
import { processLocalPhoto, type LocalPhotoJobIO, type PendingPhoto } from "./localPhotoJob";

const photo: PendingPhoto = {
  id: "image", draft_id: "draft", position: 2, shot_role: "front", is_main: true, updated_at: "old",
  original_key: "originals/polos/AB-0001/2.jpg", product_drafts: { sku: "AB-0001" },
  cutout_key: "cutout/polos/AB-0001/2.webp", cutout_web_key: "web/polos/AB-0001/2.webp",
};

function fakeIO() {
  return {
    claim: vi.fn<LocalPhotoJobIO["claim"]>().mockResolvedValue("lease"),
    render: vi.fn<LocalPhotoJobIO["render"]>().mockResolvedValue({
      full: Buffer.from("full"), web: Buffer.from("web"),
      fields: { width: 2, height: 3, bytes_cutout: 4, bytes_web: 3,
        dominant_colors: [], cutout_quality: null, needs_review: true, bg_provider: null },
    }),
    put: vi.fn<LocalPhotoJobIO["put"]>().mockResolvedValue(undefined),
    remove: vi.fn<LocalPhotoJobIO["remove"]>().mockResolvedValue(undefined),
    finish: vi.fn<LocalPhotoJobIO["finish"]>().mockResolvedValue("done"),
    fail: vi.fn<LocalPhotoJobIO["fail"]>().mockResolvedValue(true),
    warn: vi.fn<LocalPhotoJobIO["warn"]>(),
  };
}

describe("local photo job", () => {
  it("skips a claim another worker won", async () => {
    const io = fakeIO();
    io.claim.mockResolvedValue(null);
    expect(await processLocalPhoto(photo, io)).toBe("skipped");
    expect(io.render).not.toHaveBeenCalled();
  });

  it("retries draft contention with the same immutable pair and removes old objects after commit", async () => {
    const io = fakeIO();
    io.finish.mockResolvedValueOnce("retry");
    expect(await processLocalPhoto(photo, io)).toBe("review");
    const keys = io.put.mock.calls.map(([key]) => key);
    expect(keys).toHaveLength(2);
    expect(keys[0]).toMatch(/^cutout\/polos\/AB-0001\/2-[0-9a-f-]{36}\.webp$/);
    expect(io.finish).toHaveBeenNthCalledWith(2, photo, "lease", expect.objectContaining({
      cutout_key: keys[0], cutout_web_key: keys[1],
    }));
    expect(io.remove).toHaveBeenCalledWith([photo.cutout_key, photo.cutout_web_key]);
  });

  it("cleans only the generated pair if either upload fails", async () => {
    const io = fakeIO();
    io.put.mockRejectedValueOnce(new Error("R2 unavailable"));
    expect(await processLocalPhoto(photo, io)).toBe("failed");
    expect(io.finish).not.toHaveBeenCalled();
    expect(io.remove).toHaveBeenCalledWith(io.put.mock.calls.map(([key]) => key));
    expect(io.fail).toHaveBeenCalledWith(photo, "lease", expect.stringContaining("R2 unavailable"));
  });

  it("cleans new objects after losing the claimed row", async () => {
    const io = fakeIO();
    io.finish.mockResolvedValue("lost");
    expect(await processLocalPhoto(photo, io)).toBe("skipped");
    expect(io.remove).toHaveBeenCalledWith(io.put.mock.calls.map(([key]) => key));
    expect(io.fail).not.toHaveBeenCalled();
  });

  it("keeps new objects when the database response could have been lost after commit", async () => {
    const io = fakeIO();
    io.finish.mockRejectedValue(new Error("connection reset"));
    await expect(processLocalPhoto(photo, io)).rejects.toThrow("connection reset");
    expect(io.remove).not.toHaveBeenCalled();
    expect(io.fail).not.toHaveBeenCalled();
  });
});
