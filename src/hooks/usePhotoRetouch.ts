"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { requestReprocess } from "@/actions/admin/staging";
import { RateLimitError, runIronQueue, type IronJobState } from "@/lib/retouch/ironQueue";
import { DEFAULT_IRON_MODEL, type IronModelId, type IronModelStatus } from "@/lib/retouch/models";
import type { IronStrength } from "@/lib/retouch/tuning";
import type { DraftImageRow } from "@/types/staging";

export type RetouchKind = "iron" | "recut";

/** What the owner sees for a photo that is being worked on or just failed. */
export interface RetouchJob {
  kind: RetouchKind;
  state: IronJobState;
  message?: string;
}

/**
 * On-demand edits of stored photos, tracked per photo so one never blocks another:
 *  - iron:  the server generates and stores a protected rendition for approval.
 *           Several photos can be sent at once (tandas of 5, parallel, retried on a Gemini limit).
 *  - recut: sends the photo back to the processor; nothing runs on this device
 * Ironing ships only if the owner accepts it; both leave the original intact.
 * Owned by the wizard, so work in flight survives a change of step.
 */
export function usePhotoRetouch(draftId: string, onDone: () => void) {
  const [jobs, setJobs] = useState<Record<string, RetouchJob>>({});
  const activeRef = useRef(new Set<string>());
  // The other axis of the selector: who makes the guide. Strength is chosen per button; the model is a setting.
  const [model, setModel] = useState<IronModelId>(DEFAULT_IRON_MODEL);
  const [models, setModels] = useState<IronModelStatus[]>([]);
  const modelRef = useRef(model);
  useEffect(() => {
    modelRef.current = model;
  }, [model]);
  useEffect(() => {
    let cancelled = false;
    void fetch("/api/admin/retouch/models")
      .then((res) => (res.ok ? res.json() : null))
      .then((body: { models?: IronModelStatus[] } | null) => {
        if (cancelled || !body?.models) return;
        const list = body.models;
        setModels(list);
        // Never keep a model selected that this machine cannot run.
        setModel((current) => (list.find((m) => m.id === current)?.available === false ? DEFAULT_IRON_MODEL : current));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);
  const onDoneRef = useRef(onDone);
  useEffect(() => {
    onDoneRef.current = onDone;
  });

  const setJob = useCallback((imageId: string, job: RetouchJob | null) => {
    setJobs((prev) => {
      const next = { ...prev };
      if (job) next[imageId] = job;
      else delete next[imageId];
      return next;
    });
  }, []);

  const sendIron = useCallback(
    async (imageId: string, strength: IronStrength) => {
      const res = await fetch("/api/admin/retouch", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ draftId, imageId, strength, model: modelRef.current }),
      });
      if (res.ok) return;
      const body = (await res.json().catch(() => null)) as { error?: string } | null;
      if (res.status === 429) throw new RateLimitError(body?.error ?? "Gemini estÃ¡ al lÃ­mite");
      throw new Error(body?.error ?? `No se pudo planchar (${res.status})`);
    },
    [draftId],
  );

  /** "standard" (H) is the default; "strong" (H+) is a manual retry the owner reviews. */
  const ironMany = useCallback(
    async (images: readonly DraftImageRow[], strength: IronStrength = "standard") => {
      const ids = images.map((image) => image.id).filter((id) => !activeRef.current.has(id));
      if (ids.length === 0) return;
      for (const id of ids) activeRef.current.add(id);
      await runIronQueue(ids, {
        run: (id) => sendIron(id, strength),
        onState: (id, state, message) => {
          if (state === "done") {
            activeRef.current.delete(id);
            setJob(id, null);
            onDoneRef.current();
          } else {
            if (state === "failed") {
              activeRef.current.delete(id);
              onDoneRef.current();
            }
            setJob(id, { kind: "iron", state, message });
          }
        },
      });
    },
    [sendIron, setJob],
  );

  const iron = useCallback((image: DraftImageRow, strength: IronStrength = "standard") => ironMany([image], strength), [ironMany]);

  const recut = useCallback(
    async (image: DraftImageRow) => {
      if (activeRef.current.has(image.id)) return;
      activeRef.current.add(image.id);
      setJob(image.id, { kind: "recut", state: "running" });
      try {
        const result = await requestReprocess(image.id);
        if (!result.success) throw new Error(result.error);
        setJob(image.id, null);
      } catch (e) {
        setJob(image.id, { kind: "recut", state: "failed", message: e instanceof Error ? e.message : String(e) });
      } finally {
        activeRef.current.delete(image.id);
        onDoneRef.current();
      }
    },
    [setJob],
  );

  const dismiss = useCallback((imageId: string) => setJob(imageId, null), [setJob]);

  return { jobs, ironMany, iron, recut, dismiss, model, setModel, models };
}

export type PhotoRetouch = ReturnType<typeof usePhotoRetouch>;

/** Whether this photo has work running or waiting (a failed one is idle again). */
export const isJobActive = (job: RetouchJob | undefined) => !!job && job.state !== "failed";

