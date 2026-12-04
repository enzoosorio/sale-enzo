"use client";

import { useEffect, useState } from "react";

/**
 * Short-lived signed URL of a photo's private original, minted only while
 * `enabled`. It is what a photo looks like until the processor makes its web
 * rendition.
 */
export function useOriginalUrl(imageId: string, originalKey: string | null, enabled: boolean) {
  const [result, setResult] = useState<{ key: string; url: string | null } | null>(null);
  const current = result && result.key === originalKey ? result : null;
  const wanted = enabled && !!originalKey && !current;

  useEffect(() => {
    if (!wanted || !originalKey) return;
    let cancelled = false;
    fetch(`/api/admin/r2/original?imageId=${imageId}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((body: { url: string }) => !cancelled && setResult({ key: originalKey, url: body.url }))
      .catch(() => !cancelled && setResult({ key: originalKey, url: null }));
    return () => {
      cancelled = true;
    };
  }, [wanted, imageId, originalKey]);

  return {
    url: current?.url ?? null,
    failed: !!current && current.url === null,
    /** The browser could not show the file (an unsupported format, or an expired link). */
    fail: () => originalKey && setResult({ key: originalKey, url: null }),
  };
}
