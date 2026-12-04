import { deleteDraftImage, reserveDraftImage, updateDraftImage } from "@/actions/admin/staging";
import { bgProviders } from "@/lib/bg/types";
import { jobsFor, patchJob, pruneDone, recoverInterrupted, removeJob, type CaptureJob } from "@/lib/capture/queue";
import { CutoutRequestError, requestCutout } from "@/lib/capture/requestCutout";
import { runWorkerJob, WorkerCrash } from "@/lib/capture/runWorkerJob";
import { uploadPhoto } from "@/lib/capture/upload";
import { ORIGINAL_IMAGE_EXTENSIONS } from "@/lib/storage/keys";
import type { DraftImageRow } from "@/types/staging";
import type { PresignedUpload } from "@/workers/image.worker";
import { createImageWorker } from "@/workers/createImageWorker";

async function presign(
  draftId: string,
  imageId: string,
  position: number,
  kinds: PresignedUpload["kind"][],
  signal: AbortSignal,
  originalContentType?: string,
): Promise<PresignedUpload[]> {
  const res = await fetch("/api/admin/r2/presign", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ draftId, imageId, position, kinds, originalContentType }),
    signal,
  });
  if (!res.ok) throw new Error(`No se pudo preparar la subida (HTTP ${res.status})`);
  const { uploads } = (await res.json()) as { uploads: PresignedUpload[] };
  return uploads;
}

function originalContentType(job: CaptureJob) {
  if (Object.hasOwn(ORIGINAL_IMAGE_EXTENSIONS, job.file.type)) return job.file.type;
  const extension = job.fileName.split(".").at(-1)?.toLowerCase();
  return Object.entries(ORIGINAL_IMAGE_EXTENSIONS).find(([, ext]) => ext === extension)?.[0];
}

interface QueueEvents {
  onJobs: (jobs: CaptureJob[]) => void;
  onProgress: (id: string, stage: string) => void;
  onImageChange: (image: DraftImageRow) => void;
  onRefresh: () => void;
  onError: (error: unknown) => void;
}

/** One sequential lane for uploads and one for cutouts. Cutting never holds up the next original. */
export function startCaptureQueue(draftId: string, { onJobs, onProgress, onImageChange, onRefresh, onError }: QueueEvents) {
  const controller = new AbortController();
  const { signal } = controller;
  const deleting = new Set<string>();
  const active = new Map<string, { finished: Promise<void>; cutout: AbortController | null }>();
  let worker: Worker | null = null;
  const reportError = (error: unknown) => { if (!signal.aborted) onError(error); };

  function stopWorker() {
    worker?.terminate();
    worker = null;
  }

  async function refresh() {
    const stored = await jobsFor(draftId);
    if (signal.aborted) return;
    onJobs(stored);
  }

  function progress(id: string, stage: string) {
    if (!signal.aborted) {
      onProgress(id, stage);
    }
  }

  async function cutoutOnDevice(job: CaptureJob, imageId: string, position: number, jobSignal: AbortSignal) {
    try {
      const uploads = await presign(draftId, imageId, position, ["cutout", "web"], jobSignal);
      const full = uploads.find(({ kind }) => kind === "cutout");
      const web = uploads.find(({ kind }) => kind === "web");
      if (!full || !web) throw new Error("No se pudo preparar el recorte");
      // Store the upload destinations before writing so deletion can clean up an interrupted recut.
      const prepared = await updateDraftImage(imageId, { status: "processing", error: null, cutout_key: full.key, cutout_web_key: web.key });
      if (!prepared.success) throw new Error(prepared.error);
      jobSignal.throwIfAborted();
      worker ??= createImageWorker();
      const done = await runWorkerJob(
        worker, { jobId: job.id, mode: "recut", file: job.file, uploads, providers: bgProviders() },
        (stage) => progress(job.id, stage), undefined, jobSignal,
      );
      if (done.mode !== "recut") throw new Error("El worker devolvió un resultado inesperado");
      jobSignal.throwIfAborted();
      const saved = await updateDraftImage(imageId, { ...done.result, status: "done", error: null });
      if (!saved.success) throw new Error(saved.error);
      return saved.data;
    } catch (error) {
      if (jobSignal.aborted || error instanceof WorkerCrash) stopWorker();
      if (!jobSignal.aborted) {
        await updateDraftImage(imageId, { status: "failed", error: error instanceof Error ? error.message : String(error) });
      }
      throw error;
    }
  }

  async function processJob(job: CaptureJob, jobSignal: AbortSignal) {
    const originalUploaded = !!job.originalUploaded;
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

      if (!originalUploaded) {
        progress(job.id, "upload-original");
        const [original] = await presign(draftId, imageId, position, ["original"], signal, originalContentType(job));
        if (!original) throw new Error("No se recibió la dirección para subir la foto");
        await uploadPhoto(original, job.file, signal);
        const saved = await updateDraftImage(imageId, {
          original_key: original.key, bytes_original: job.file.size, status: "pending", error: null,
        });
        if (!saved.success) throw new Error(saved.error);
        await patchJob(job.id, { originalUploaded: true, status: "queued", stage: undefined });
        if (!signal.aborted) {
          onImageChange(saved.data);
          scheduleCutouts();
        }
      } else {
        progress(job.id, "server-cutout");
        const started = performance.now();
        const reservedId = imageId;
        const reservedPosition = position;
        const saved = await requestCutout(draftId, reservedId, { signal: jobSignal }).catch((error: unknown) => {
          if (!(error instanceof CutoutRequestError) || (error.status !== 503 && error.status !== 501)) throw error;
          jobSignal.throwIfAborted();
          return cutoutOnDevice(job, reservedId, reservedPosition, jobSignal);
        });
        jobSignal.throwIfAborted();
        await patchJob(job.id, { status: "done", stage: undefined, ms: Math.round(performance.now() - started) });
        if (!signal.aborted) {
          onImageChange(saved);
          onRefresh();
        }
        await removeJob(job.id).catch(reportError);
      }
    } catch (e) {
      if (jobSignal.aborted) return;
      const error = e instanceof Error ? e.message : String(e);
      await patchJob(job.id, { status: "failed", error, stage: undefined });
      if (originalUploaded) {
        onRefresh();
      } else if (imageId) {
        const saved = await updateDraftImage(imageId, { status: "failed", error });
        if (saved.success && !signal.aborted) onImageChange(saved.data);
      }
    }
  }

  async function drain(originalUploaded: boolean) {
    while (!signal.aborted) {
      const job = (await jobsFor(draftId)).find((candidate) =>
        candidate.status === "queued" && !!candidate.originalUploaded === originalUploaded && !deleting.has(candidate.id),
      );
      if (!job || signal.aborted) return;
      const cutout = originalUploaded ? new AbortController() : null;
      const abortOnStop = () => cutout?.abort();
      if (cutout) signal.addEventListener("abort", abortOnStop, { once: true });
      const finished = processJob(job, cutout?.signal ?? signal);
      active.set(job.id, { finished, cutout });
      try {
        await finished;
      } finally {
        signal.removeEventListener("abort", abortOnStop);
        active.delete(job.id);
        await refresh();
      }
    }
  }

  const ready = recoverInterrupted(draftId).then(() => pruneDone(draftId)).then(refresh).catch(reportError);
  let originals = ready;
  let cutouts = ready;

  // Chain wakeups so a photo added while a lane is checking for work is picked up.
  function scheduleCutouts() {
    cutouts = cutouts.then(() => drain(true)).catch(reportError);
  }
  const wake = () => {
    originals = originals.then(() => drain(false)).catch(reportError);
    scheduleCutouts();
  };
  wake();

  return {
    wake,
    async deleteJob(job: CaptureJob) {
      if (deleting.has(job.id)) return;
      deleting.add(job.id);
      try {
        const running = active.get(job.id);
        // The upload must record its private key so deletion can remove it.
        // A server cutout can run concurrently and will discard unused renditions.
        running?.cutout?.abort();
        await running?.finished.catch(reportError);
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
      stopWorker();
    },
  };
}
