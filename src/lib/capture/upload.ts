import type { PresignedUpload } from "@/workers/image.worker";

/** Retry network errors and 5xx once. A rejected or expired signature needs a new URL. */
export async function uploadPhoto(upload: PresignedUpload, body: Blob, signal?: AbortSignal): Promise<void> {
  let failure = "error de conexión";
  for (let attempt = 0; attempt < 2; attempt++) {
    signal?.throwIfAborted();
    try {
      const res = await fetch(upload.url, { method: "PUT", body, headers: { "content-type": upload.contentType }, signal });
      if (res.ok) return;
      failure = `HTTP ${res.status}`;
      if (res.status < 500) break;
    } catch {
      signal?.throwIfAborted();
    }
  }
  throw new Error(`No se pudo subir la foto (${failure})`);
}
