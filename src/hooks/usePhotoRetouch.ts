"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { requestReprocess } from "@/actions/admin/staging";
import type { DraftImageRow } from "@/types/staging";

export type RetouchKind = "iron" | "recut";

export interface RetouchBusy {
  imageId: string;
  kind: RetouchKind;
}

/**
 * On-demand edits of one stored photo, one at a time:
 *  - iron:  the server generates and stores a protected rendition for approval
 *  - recut: sends the photo back to the processor; nothing runs on this device
 * Ironing ships only if the owner accepts it; both leave the original intact.
 * Owned by the wizard, so an edit survives a change of step.
 */
export function usePhotoRetouch(draftId: string, onDone: () => void) {
  const [busy, setBusy] = useState<RetouchBusy | null>(null);
  const [error, setError] = useState<{ imageId: string; message: string } | null>(null);
  const runningRef = useRef(false);
  const onDoneRef = useRef(onDone);
  useEffect(() => {
    onDoneRef.current = onDone;
  });

  const guard = useCallback(async (next: RetouchBusy, run: () => Promise<void>) => {
    if (runningRef.current) return;
    runningRef.current = true;
    setError(null);
    setBusy(next);
    try {
      await run();
    } catch (e) {
      setError({ imageId: next.imageId, message: e instanceof Error ? e.message : String(e) });
    } finally {
      runningRef.current = false;
      setBusy(null);
      onDoneRef.current();
    }
  }, []);

  const iron = useCallback(
    (image: DraftImageRow) =>
      guard({ imageId: image.id, kind: "iron" }, async () => {
        const res = await fetch("/api/admin/retouch", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ draftId, imageId: image.id }),
        });
        if (!res.ok) {
          const body = (await res.json().catch(() => null)) as { error?: string } | null;
          throw new Error(body?.error ?? `No se pudo planchar (${res.status})`);
        }
      }),
    [draftId, guard],
  );

  const recut = useCallback(
    (image: DraftImageRow) =>
      guard({ imageId: image.id, kind: "recut" }, async () => {
        const result = await requestReprocess(image.id);
        if (!result.success) throw new Error(result.error);
      }),
    [guard],
  );

  return { busy, error, iron, recut };
}

export type PhotoRetouch = ReturnType<typeof usePhotoRetouch>;
