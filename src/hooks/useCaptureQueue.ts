"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import toast from "react-hot-toast";
import { deleteDraftImage } from "@/actions/admin/staging";
import type { ShotRole } from "@/lib/catalog/schema";
import { enqueue, patchJob, type CaptureJob } from "@/lib/capture/queue";
import { startCaptureQueue } from "@/lib/capture/queueRunner";
import type { DraftImageRow } from "@/types/staging";

const showError = (e: unknown) => toast.error(e instanceof Error ? e.message : "No se pudo guardar la foto");

/** Persist originals independently of sequential server cutouts. */
export function useCaptureQueue(
  draftId: string,
  ensureDraft: () => Promise<string>,
  onImageChange: (image: DraftImageRow) => void,
  onRefresh: () => void,
  onImageRemoved: (id: string) => void,
) {
  const [jobs, setJobs] = useState<CaptureJob[]>([]);
  const queueRef = useRef<{ draftId: string; runner: ReturnType<typeof startCaptureQueue> } | null>(null);
  const eventsRef = useRef({ onImageChange, onRefresh });
  useEffect(() => {
    eventsRef.current = { onImageChange, onRefresh };
  }, [onImageChange, onRefresh]);

  useEffect(() => {
    if (!draftId) return;
    const runner = startCaptureQueue(draftId, {
      onJobs: (stored) => setJobs((previous) => {
        const stages = new Map(previous.map((job) => [job.id, job.stage]));
        return stored.map((job) => job.status === "processing" ? { ...job, stage: stages.get(job.id) } : job);
      }),
      onProgress: (id, stage) => setJobs((previous) => previous.map((job) => job.id === id ? { ...job, stage } : job)),
      onImageChange: (image) => eventsRef.current.onImageChange(image),
      onRefresh: () => eventsRef.current.onRefresh(),
      onError: showError,
    });
    queueRef.current = { draftId, runner };
    return () => {
      runner.stop();
      queueRef.current = null;
    };
  }, [draftId]);

  const addFiles = useCallback(async (files: File[], role: ShotRole | null) => {
    if (!files.length) return;
    try {
      const id = draftId || await ensureDraft();
      const added = await enqueue(id, files, role);
      setJobs((previous) => {
        const known = new Set(previous.map((job) => job.id));
        return [...previous, ...added.filter((job) => !known.has(job.id))];
      });
      if (queueRef.current?.draftId === id) queueRef.current.runner.wake();
    } catch (e) {
      showError(e);
    }
  }, [draftId, ensureDraft]);

  const retry = useCallback(async (jobId: string) => {
    try {
      await patchJob(jobId, { status: "queued", error: undefined });
      queueRef.current?.runner.wake();
    } catch (e) {
      showError(e);
    }
  }, []);

  const deletePhoto = useCallback(async (imageId: string | null, job?: CaptureJob) => {
    if (job && queueRef.current?.draftId === job.draftId) {
      imageId = await queueRef.current.runner.deleteJob(job) ?? null;
    } else if (imageId) {
      const result = await deleteDraftImage(imageId);
      if (!result.success) throw new Error(result.error);
    }
    if (imageId) {
      onImageRemoved(imageId);
      onRefresh();
    }
  }, [onImageRemoved, onRefresh]);

  return { jobs, addFiles, retry, deletePhoto };
}
