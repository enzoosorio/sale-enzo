import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deleteDraftImage, reserveDraftImage, updateDraftImage } from "@/actions/admin/staging";
import { hasRequiredOriginals } from "./photoSlots";
import { jobsFor, patchJob, pruneDone, recoverInterrupted, removeJob, type CaptureJob } from "./queue";
import { startCaptureQueue } from "./queueRunner";
import { runWorkerJob } from "./runWorkerJob";
import type { DraftImageRow } from "@/types/staging";

vi.mock("@/actions/admin/staging", () => ({ deleteDraftImage: vi.fn(), reserveDraftImage: vi.fn(), updateDraftImage: vi.fn() }));
vi.mock("./queue", () => ({
  jobsFor: vi.fn(), patchJob: vi.fn(), pruneDone: vi.fn(), recoverInterrupted: vi.fn(), removeJob: vi.fn(),
}));
vi.mock("./runWorkerJob", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./runWorkerJob")>()),
  runWorkerJob: vi.fn(),
}));
vi.mock("@/workers/createImageWorker", () => ({ createImageWorker: () => ({ terminate: vi.fn() }) }));

function job(role: "front" | "back"): CaptureJob {
  return {
    id: role, draftId: "draft", file: new Blob([role], { type: "image/png" }), fileName: `${role}.png`, role, createdAt: 0,
    status: "queued", imageId: null, position: null,
  };
}

describe("capture queue", () => {
  let jobs: CaptureJob[];
  let images: DraftImageRow[];
  let uploads: string[];
  let stop: (() => void) | undefined;
  const cutout = vi.fn<(image: DraftImageRow) => Promise<Response>>();

  beforeEach(() => {
    jobs = [job("front"), job("back")];
    images = [];
    uploads = [];
    cutout.mockImplementation(async (image) => {
      Object.assign(image, { status: "done", cutout_key: "cutout", cutout_web_key: "web", bg_provider: "replicate" });
      return Response.json({ image });
    });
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
        id: String(role), draft_id: "draft", position: images.length + 1,
        shot_role: role, original_key: null, status: "pending",
      } as DraftImageRow;
      images.push(row);
      return { success: true, data: { ...row } };
    });
    vi.mocked(updateDraftImage).mockImplementation(async (id, patch) => {
      const row = Object.assign(images.find((image) => image.id === id)!, patch);
      return { success: true, data: { ...row } };
    });
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
      if (init.method === "PUT") {
        uploads.push(url);
        return new Response(null);
      }
      if (url === "/api/admin/cutout") {
        const { imageId } = JSON.parse(String(init.body)) as { imageId: string };
        const request = cutout(images.find((image) => image.id === imageId)!);
        const aborted = new Promise<Response>((_, reject) => {
          init.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
        });
        return Promise.race([request, aborted]);
      }
      const { kinds, position } = JSON.parse(String(init.body)) as { kinds: string[]; position: number };
      return Response.json({ uploads: kinds.map((kind) => ({ kind, url: `${kind}/${position}`, key: `${kind}/${position}` })) });
    }));
  });

  afterEach(() => {
    stop?.();
    vi.unstubAllGlobals();
    vi.resetAllMocks();
  });

  function start() {
    const visible = new Map<string, DraftImageRow>();
    const runner = startCaptureQueue("draft", {
      onJobs: vi.fn(), onProgress: vi.fn(), onImageChange: (row) => visible.set(row.id, row),
      onRefresh: vi.fn(), onError: vi.fn(),
    });
    stop = runner.stop;
    return { ...runner, visible };
  }

  it("enables analysis after two original uploads while the server is still cutting the first photo", async () => {
    const blocked = Promise.withResolvers<void>();
    const complete = cutout.getMockImplementation()!;
    cutout.mockImplementationOnce(async (image) => {
      await blocked.promise;
      return complete(image);
    });
    const { visible } = start();

    await vi.waitFor(() => expect(hasRequiredOriginals([...visible.values()])).toBe(true));
    expect(visible.get("front")?.status).toBe("pending");
    expect(visible.get("back")?.status).toBe("pending");
    expect(uploads).toEqual(["original/1", "original/2"]);
    expect(fetch).toHaveBeenCalledWith("/api/admin/r2/presign", expect.objectContaining({
      body: expect.stringContaining('"originalContentType":"image/png"'),
    }));
    expect(cutout).toHaveBeenCalledTimes(1);

    blocked.resolve();
    await vi.waitFor(() => expect(visible.get("back")?.status).toBe("done"));
    expect(visible.get("front")?.original_key).toBe("original/1");
  });

  it("keeps the original available after a cutout failure and retries only the cutout", async () => {
    cutout.mockImplementationOnce(async (image) => {
      image.status = "failed";
      return Response.json({ error: "El servicio de recorte no pudo procesar la foto" }, { status: 502 });
    });
    const { visible, wake } = start();

    await vi.waitFor(() => expect(jobs.find((item) => item.id === "front")?.status).toBe("failed"));
    expect(visible.get("front")?.original_key).toBe("original/1");
    expect(updateDraftImage).not.toHaveBeenCalledWith("front", expect.objectContaining({ status: "failed" }));
    await patchJob("front", { status: "queued" });
    wake();
    await vi.waitFor(() => expect(visible.get("front")?.status).toBe("done"));
    expect(uploads).toEqual(["original/1", "original/2"]);
  });

  it("does not consider a queued photo or an optional shot a replacement for the back original", () => {
    expect(hasRequiredOriginals([
      { shot_role: "front", original_key: "front" },
      { shot_role: "back", original_key: null },
      { shot_role: "label", original_key: "label" },
    ])).toBe(false);
  });

  it("deletes an uploaded photo during a cutout and lets the next photo finish", async () => {
    cutout.mockImplementationOnce(() => new Promise(() => {}));
    const { deleteJob, visible } = start();

    await vi.waitFor(() => expect(cutout).toHaveBeenCalledTimes(1));
    await expect(deleteJob(jobs.find((item) => item.id === "front")!)).resolves.toBe("front");
    await vi.waitFor(() => expect(visible.get("back")?.status).toBe("done"));
    expect(deleteDraftImage).toHaveBeenCalledWith("front");
    expect(images.map((image) => image.id)).toEqual(["back"]);
    expect(jobs.some((item) => item.id === "front")).toBe(false);
  });

  it("uses the device for cutouts when the server provider is unavailable", async () => {
    cutout.mockResolvedValueOnce(Response.json({ error: "Recorte de servidor sin configurar" }, { status: 503 }));
    vi.mocked(runWorkerJob).mockResolvedValueOnce({
      type: "done", jobId: "front", mode: "recut",
      result: {
        cutout_key: "cutout/1", cutout_web_key: "web/1", bytes_cutout: 1, bytes_web: 1,
        width: 1, height: 1, dominant_colors: [], bg_provider: "imgly",
        cutout_quality: { verdict: "ok", reasons: [], coverage: 0.5, bboxRatio: 0.5, edgeTouch: 0, softAlphaRatio: 0, components: 1, strayShare: 0 },
        needs_review: false, ms: 1,
      },
    });
    const { visible } = start();
    await vi.waitFor(() => expect(visible.get("front")?.status).toBe("done"));
    expect(visible.get("front")?.original_key).toBe("original/1");
    expect(runWorkerJob).toHaveBeenCalledTimes(1);
  });
});
