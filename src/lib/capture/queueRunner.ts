import { deleteDraftImage, reserveDraftImage, updateDraftImage } from "@/actions/admin/staging";
import { jobsFor, patchJob, pruneDone, recoverInterrupted, removeJob, type CaptureJob } from "@/lib/capture/queue";
import { uploadPhoto, type PresignedUpload } from "@/lib/capture/upload";
import { ORIGINAL_IMAGE_EXTENSIONS } from "@/lib/storage/keys";
import type { DraftImageRow } from "@/types/staging";

async function presignOriginal(
  draftId: string,
  imageId: string,
  position: number,
  signal: AbortSignal,
  originalContentType?: string,
): Promise<PresignedUpload> {
  const res = await fetch("/api/admin/r2/presign", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ draftId, imageId, position, originalContentType }),
    signal,
  });
  if (!res.ok) throw new Error(`No se pudo preparar la subida (HTTP ${res.status})`);
  const { upload } = (await res.json()) as { upload?: PresignedUpload };
  if (!upload) throw new Error("No se recibió la dirección para subir la foto");
  return upload;
}

function originalContentType(job: CaptureJob) {
  if (Object.hasOwn(ORIGINAL_IMAGE_EXTENSIONS, job.file.type)) return job.file.type;
  const extension = job.fileName.split(".").at(-1)?.toLowerCase();
  return Object.entries(ORIGINAL_IMAGE_EXTENSIONS).find(([, ext]) => ext === extension)?.[0];
}

interface QueueEvents {
  onJobs: (jobs: CaptureJob[]) => void;
  onImageChange: (image: DraftImageRow) => void;
  onRefresh: () => void;
  onError: (error: unknown) => void;
}

/**
 * Uploads a draft's originals, one at a time, and records each `original_key` as
 * soon as its file is stored. That is all the capturing device does: the photo
 * stays `pending` for the processor (docs/CAPTURE_CONTRACTS.md). No image model
 * is ever downloaded or run here.
 */
export function startCaptureQueue(draftId: string, { onJobs, onImageChange, onRefresh, onError }: QueueEvents) {
  const controller = new AbortController();
  const { signal } = controller;
  const deleting = new Set<string>();
  const active = new Map<string, Promise<void>>();
  const reportError = (error: unknown) => { if (!signal.aborted) onError(error); };

  async function refresh() {
    const stored = await jobsFor(draftId);
    if (signal.aborted) return;
    onJobs(stored);
  }

  /** The server has the original: the local copy of the file is no longer needed. */
  async function finish(job: CaptureJob) {
    await patchJob(job.id, { status: "done", originalUploaded: true });
    await removeJob(job.id).catch(reportError);
  }

  async function processJob(job: CaptureJob) {
    // Queued by an earlier version only to be cut out on this device.
    if (job.originalUploaded) return finish(job);

    await patchJob(job.id, { status: "processing" });
    await refresh();
    let { imageId, position } = job;
    try {
      if (!imageId || position === null) {
        const reserved = await reserveDraftImage(draftId, job.role ?? null);
        if (!reserved.success) throw new Error(reserved.error);
        ({ id: imageId, position } = reserved.data);
        await patchJob(job.id, { imageId, position });
        if (!signal.aborted) onImageChange(reserved.data);
      }
      signal.throwIfAborted();

      const upload = await presignOriginal(draftId, imageId, position, signal, originalContentType(job));
      await uploadPhoto(upload, job.file, signal);
      const saved = await updateDraftImage(imageId, {
        original_key: upload.key, bytes_original: job.file.size, status: "pending", error: null,
      });
      if (!saved.success) throw new Error(saved.error);
      if (!signal.aborted) onImageChange(saved.data);
      await finish(job);
      if (!signal.aborted) onRefresh();
    } catch (e) {
      if (signal.aborted) return;
      const error = e instanceof Error ? e.message : String(e);
      await patchJob(job.id, { status: "failed", error });
      if (imageId) {
        const saved = await updateDraftImage(imageId, { status: "failed", error });
        if (saved.success && !signal.aborted) onImageChange(saved.data);
      }
    }
  }

  async function drain() {
    while (!signal.aborted) {
      const job = (await jobsFor(draftId)).find((candidate) => candidate.status === "queued" && !deleting.has(candidate.id));
      if (!job || signal.aborted) return;
      const finished = processJob(job);
      active.set(job.id, finished);
      try {
        await finished;
      } finally {
        active.delete(job.id);
        await refresh();
      }
    }
  }

  let lane = recoverInterrupted(draftId).then(() => pruneDone(draftId)).then(refresh).catch(reportError);

  // Chain wakeups so a photo added while the lane is checking for work is picked up.
  const wake = () => {
    lane = lane.then(drain).catch(reportError);
  };
  wake();

  return {
    wake,
    async deleteJob(job: CaptureJob) {
      if (deleting.has(job.id)) return;
      deleting.add(job.id);
      try {
        // A running upload must record its private key first, so deletion can remove the object.
        await active.get(job.id)?.catch(reportError);
        const stored = (await jobsFor(draftId)).find(({ id }) => id === job.id);
        const imageId = stored?.imageId ?? job.imageId;
        if (imageId) {
          const deleted = await deleteDraftImage(imageId);
          if (!deleted.success) throw new Error(deleted.error);
        }
        await removeJob(job.id);
        return imageId;
      } catch (error) {
        await patchJob(job.id, { status: "failed", error: "No se pudo eliminar la foto" });
        throw error;
      } finally {
        deleting.delete(job.id);
        await refresh();
      }
    },
    stop() {
      controller.abort();
    },
  };
}
