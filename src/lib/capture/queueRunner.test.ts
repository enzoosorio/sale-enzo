import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deleteDraftImage, reserveDraftImage, updateDraftImage } from "@/actions/admin/staging";
import type { ShotRole } from "@/lib/catalog/schema";
import { hasRequiredOriginals } from "./photoSlots";
import { isUnprocessed } from "./photoState";
import { jobsFor, patchJob, pruneDone, recoverInterrupted, removeJob, type CaptureJob } from "./queue";
import { startCaptureQueue } from "./queueRunner";
import type { DraftImageRow } from "@/types/staging";

vi.mock("@/actions/admin/staging", () => ({ deleteDraftImage: vi.fn(), reserveDraftImage: vi.fn(), updateDraftImage: vi.fn() }));
vi.mock("./queue", () => ({
  jobsFor: vi.fn(), patchJob: vi.fn(), pruneDone: vi.fn(), recoverInterrupted: vi.fn(), removeJob: vi.fn(),
}));

function job(role: ShotRole, overrides: Partial<CaptureJob> = {}): CaptureJob {
  return {
    id: role, draftId: "draft", file: new Blob([role], { type: "image/png" }), fileName: `${role}.png`, role, createdAt: 0,
    status: "queued", imageId: null, position: null, ...overrides,
  };
}

describe("capture queue", () => {
  let jobs: CaptureJob[];
  let images: DraftImageRow[];
  let requests: string[];
  let stop: (() => void) | undefined;
  const put = vi.fn<(url: string) => Promise<Response>>();
  const worker = vi.fn();

  beforeEach(() => {
    jobs = [job("front"), job("back")];
    images = [];
    let reserved = 0;
    requests = [];
    put.mockImplementation(async () => new Response(null));
    vi.mocked(recoverInterrupted).mockResolvedValue(undefined);
    vi.mocked(pruneDone).mockResolvedValue(undefined);
    vi.mocked(jobsFor).mockImplementation(async () => jobs.map((item) => ({ ...item })));
    vi.mocked(patchJob).mockImplementation(async (id, patch) => { Object.assign(jobs.find((item) => item.id === id)!, patch); });
    vi.mocked(removeJob).mockImplementation(async (id) => { jobs = jobs.filter((item) => item.id !== id); });
    vi.mocked(deleteDraftImage).mockImplementation(async (id) => {
      images = images.filter((image) => image.id !== id);
      return { success: true, data: undefined };
    });
    vi.mocked(reserveDraftImage).mockImplementation(async (_, role) => {
      const row = {
        id: String(role), draft_id: "draft", position: ++reserved,
        shot_role: role, original_key: null, status: "pending",
      } as DraftImageRow;
      images.push(row);
      return { success: true, data: { ...row } };
    });
    vi.mocked(updateDraftImage).mockImplementation(async (id, patch) => {
      const row = Object.assign(images.find((image) => image.id === id)!, patch);
      return { success: true, data: { ...row } };
    });
    vi.stubGlobal("Worker", worker);
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
      requests.push(`${init.method} ${url}`);
      if (init.method === "PUT") return put(url);
      const { position, originalContentType } = JSON.parse(String(init.body)) as { position: number; originalContentType: string };
      return Response.json({ upload: { kind: "original", key: `original/${position}`, url: `put/${position}`, contentType: originalContentType } });
    }));
  });

  afterEach(() => {
    stop?.();
    vi.unstubAllGlobals();
    vi.resetAllMocks();
  });

  function start() {
    const visible = new Map<string, DraftImageRow>();
    const onRefresh = vi.fn();
    const runner = startCaptureQueue("draft", {
      onJobs: vi.fn(), onImageChange: (row) => visible.set(row.id, row), onRefresh, onError: vi.fn(),
    });
    stop = runner.stop;
    return { ...runner, visible, onRefresh };
  }

  it("enables analysis after uploading front and detail, with no processing on the device", async () => {
    jobs = [job("front"), job("detail")];
    const { visible } = start();

    await vi.waitFor(() => expect(jobs).toEqual([]));
    expect(hasRequiredOriginals([...visible.values()])).toBe(true);
    // Nothing but asking where to upload and uploading: no model, no cutout request, no worker.
    expect(requests).toEqual(["POST /api/admin/r2/presign", "PUT put/1", "POST /api/admin/r2/presign", "PUT put/2"]);
    expect(worker).not.toHaveBeenCalled();
    expect([...visible.values()].every(isUnprocessed)).toBe(true);
    expect(visible.get("front")).toMatchObject({ original_key: "original/1", status: "pending", bytes_original: 5 });
    expect(fetch).toHaveBeenCalledWith("/api/admin/r2/presign", expect.objectContaining({
      body: expect.stringContaining('"originalContentType":"image/png"'),
    }));
  });

  it("does not enable analysis until the detail original is stored", async () => {
    jobs = [job("front"), job("detail")];
    const blocked = Promise.withResolvers<Response>();
    put.mockResolvedValueOnce(new Response(null)).mockReturnValueOnce(blocked.promise);
    const { visible } = start();

    await vi.waitFor(() => expect(put).toHaveBeenCalledTimes(2));
    expect(visible.get("front")?.original_key).toBe("original/1");
    expect(hasRequiredOriginals([...visible.values()])).toBe(false);

    blocked.resolve(new Response(null));
    await vi.waitFor(() => expect(hasRequiredOriginals([...visible.values()])).toBe(true));
  });

  it("marks a failed upload, carries on with the next photo and reuses the row on retry", async () => {
    put.mockResolvedValueOnce(new Response(null, { status: 403 }));
    const { visible, wake } = start();

    await vi.waitFor(() => expect(visible.get("back")?.original_key).toBe("original/2"));
    expect(jobs.map((item) => [item.id, item.status])).toEqual([["front", "failed"]]);
    expect(visible.get("front")).toMatchObject({ status: "failed", original_key: null });

    await patchJob("front", { status: "queued" });
    wake();
    await vi.waitFor(() => expect(jobs).toEqual([]));
    expect(visible.get("front")).toMatchObject({ status: "pending", original_key: "original/1" });
    expect(reserveDraftImage).toHaveBeenCalledTimes(2);
  });

  it("drops a job left over from on-device cutouts without uploading it again", async () => {
    jobs = [job("front", { status: "queued", imageId: "front", position: 1, originalUploaded: true })];
    start();

    await vi.waitFor(() => expect(jobs).toEqual([]));
    expect(requests).toEqual([]);
    expect(updateDraftImage).not.toHaveBeenCalled();
  });

  it("deletes a photo only after its running upload has recorded the original", async () => {
    const blocked = Promise.withResolvers<Response>();
    put.mockReturnValueOnce(blocked.promise);
    const { deleteJob, visible } = start();

    await vi.waitFor(() => expect(put).toHaveBeenCalledTimes(1));
    const deletion = deleteJob(jobs.find((item) => item.id === "front")!);
    expect(deleteDraftImage).not.toHaveBeenCalled();

    blocked.resolve(new Response(null));
    await expect(deletion).resolves.toBe("front");
    await vi.waitFor(() => expect(visible.get("back")?.original_key).toBe("original/2"));
    expect(deleteDraftImage).toHaveBeenCalledWith("front");
    expect(images.map((image) => image.id)).toEqual(["back"]);
  });
});
