import type { DraftImageRow } from "@/types/staging";

export class CutoutRequestError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

export async function requestCutout(draftId: string, imageId: string, options?: { force?: boolean; signal?: AbortSignal }) {
  const res = await fetch("/api/admin/cutout", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ draftId, imageId, force: options?.force }),
    signal: options?.signal,
  });
  const body = await res.json().catch(() => null) as { image?: DraftImageRow; error?: string } | null;
  if (!res.ok || !body?.image) {
    throw new CutoutRequestError(body?.error ?? `No se pudo procesar el recorte (HTTP ${res.status})`, res.status);
  }
  return body.image;
}
