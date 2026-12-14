"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import gsap from "gsap";
import { pointerToPixel, sampleHex } from "@/lib/capture/colorPick";
import { slotLabel } from "@/lib/capture/photoSlots";
import { orderedDoneImages } from "@/lib/staging/draftToPreview";
import type { DraftWithImages } from "@/types/staging";

const MAX_PHOTOS = 4;
const LOUPE = 72;

interface Loaded {
  data: Uint8ClampedArray;
  width: number;
  height: number;
  bitmap: ImageBitmap;
}

/** Fetches a draft photo through our own origin so the canvas can read its pixels. */
async function loadPhoto(draftId: string, imageId: string, signal: AbortSignal): Promise<Loaded> {
  const res = await fetch(`/api/admin/draft-photo?draftId=${draftId}&imageId=${imageId}`, { signal });
  if (!res.ok) throw new Error("No se pudo cargar la foto");
  const bitmap = await createImageBitmap(await res.blob());
  const canvas = document.createElement("canvas");
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("Canvas no disponible");
  ctx.drawImage(bitmap, 0, 0);
  return { data: ctx.getImageData(0, 0, bitmap.width, bitmap.height).data, width: bitmap.width, height: bitmap.height, bitmap };
}

/**
 * Pick a color from the garment photos. Mouse: move to preview the pixel under the
 * cursor, click to use it. Touch: drag the finger (the loupe sits above it so the
 * finger does not hide the pixel) and lift to use it.
 */
export function ColorPickerSheet({
  open,
  draft,
  slotLabel: title,
  current,
  onClose,
  onPick,
}: {
  open: boolean;
  draft: DraftWithImages;
  slotLabel: string;
  current: string | null;
  onClose: () => void;
  onPick: (hex: string) => void;
}) {
  const photos = useMemo(() => orderedDoneImages(draft.images).slice(0, MAX_PHOTOS), [draft.images]);
  const [photoId, setPhotoId] = useState<string | null>(null);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const cache = useRef(new Map<string, Promise<Loaded>>());
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const loupeRef = useRef<HTMLDivElement>(null);
  const activeId = photoId ?? photos[0]?.id ?? null;

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  // Photos are fetched once per opening and kept while the draft stays on screen.
  useEffect(() => {
    if (!open || !activeId) return;
    const controller = new AbortController();
    setLoaded(null);
    setError(null);
    let promise = cache.current.get(activeId);
    if (!promise) {
      promise = loadPhoto(draft.id, activeId, controller.signal);
      cache.current.set(activeId, promise);
      promise.catch(() => cache.current.delete(activeId));
    }
    promise.then(setLoaded, (e: unknown) => !controller.signal.aborted && setError(e instanceof Error ? e.message : "Error"));
    return () => controller.abort();
  }, [open, activeId, draft.id]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !loaded) return;
    canvas.width = loaded.width;
    canvas.height = loaded.height;
    canvas.getContext("2d")?.drawImage(loaded.bitmap, 0, 0);
  }, [loaded]);

  const colorAt = useCallback(
    (e: React.PointerEvent<HTMLCanvasElement>): string | null => {
      if (!loaded) return null;
      const point = pointerToPixel(e.clientX, e.clientY, e.currentTarget.getBoundingClientRect(), loaded.width, loaded.height);
      return point && sampleHex(loaded.data, loaded.width, loaded.height, point.x, point.y);
    },
    [loaded],
  );

  const track = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const hex = colorAt(e);
    setHover(hex);
    const loupe = loupeRef.current;
    if (!loupe) return;
    const box = e.currentTarget.parentElement!.getBoundingClientRect();
    // Touch: float above the finger. Mouse: sit beside the cursor.
    const lift = e.pointerType === "touch" ? LOUPE + 24 : LOUPE / 2;
    gsap.set(loupe, { x: e.clientX - box.left - LOUPE / 2, y: e.clientY - box.top - lift - LOUPE / 2, autoAlpha: hex ? 1 : 0 });
  };

  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center">
      <button type="button" aria-label="Cerrar" className="absolute inset-0 bg-black/50" onClick={onClose} />
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`Elegir ${title.toLowerCase()}`}
        className="relative flex max-h-[96dvh] w-full max-w-2xl flex-col gap-3 rounded-t-3xl bg-white p-4 pb-[max(1rem,env(safe-area-inset-bottom))] shadow-xl sm:rounded-3xl"
      >
        <div className="flex items-center justify-between gap-3">
          <h2 className="font-prata text-lg text-gray-900">{title}</h2>
          <div className="flex items-center gap-2 text-xs text-gray-600">
            {current && <span className="h-5 w-5 rounded-full border border-gray-300" style={{ background: current }} title={`Actual ${current}`} />}
            <span className="h-5 w-5 rounded-full border border-gray-300" style={{ background: hover ?? "transparent" }} />
            <span className="w-16 font-mono">{hover ?? "—"}</span>
          </div>
        </div>

        {photos.length > 1 && (
          <div className="flex gap-2 overflow-x-auto" role="tablist">
            {photos.map((p) => (
              <button
                key={p.id}
                type="button"
                role="tab"
                aria-selected={p.id === activeId}
                onClick={() => { setPhotoId(p.id); setHover(null); }}
                className={`shrink-0 rounded-full border px-3 py-1 text-sm ${p.id === activeId ? "border-gray-900 bg-gray-900 text-white" : "border-gray-300 text-gray-700"}`}
              >
                {p.shot_role ? slotLabel(p.shot_role) : `Foto ${p.position}`}
              </button>
            ))}
          </div>
        )}

        <div className="relative h-[58dvh] overflow-hidden rounded-2xl bg-[conic-gradient(#e5e7eb_25%,#f3f4f6_0_50%,#e5e7eb_0_75%,#f3f4f6_0)] [background-size:24px_24px]">
          {!activeId && <p className="p-6 text-sm text-gray-600">Aún no hay fotos procesadas para elegir un color.</p>}
          {activeId && !loaded && !error && <p className="p-6 text-sm text-gray-600">Cargando foto…</p>}
          {error && <p className="p-6 text-sm text-red-700">{error}</p>}
          <canvas
            ref={canvasRef}
            aria-label="Foto de la prenda: mueve el cursor o el dedo para elegir un color"
            className={`h-full w-full cursor-crosshair object-contain [touch-action:none] ${loaded ? "" : "invisible"}`}
            onPointerMove={track}
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId);
              track(e);
            }}
            onPointerLeave={() => {
              setHover(null);
              if (loupeRef.current) gsap.set(loupeRef.current, { autoAlpha: 0 });
            }}
            onPointerUp={(e) => {
              const hex = colorAt(e);
              if (hex) onPick(hex);
            }}
          />
          <div
            ref={loupeRef}
            aria-hidden
            className="pointer-events-none absolute left-0 top-0 rounded-full border-4 border-white shadow-lg ring-1 ring-black/30 will-change-transform"
            style={{ width: LOUPE, height: LOUPE, background: hover ?? "transparent", visibility: "hidden" }}
          />
        </div>

        <p className="text-xs text-gray-500">
          Pasa el cursor sobre la prenda y haz clic en el tono real de la tela. En el celular, arrastra el dedo y suéltalo sobre el color.
        </p>
        <button type="button" onClick={onClose} className="self-end rounded-full border border-gray-300 px-4 py-2 text-sm text-gray-700">
          Cancelar
        </button>
      </div>
    </div>
  );
}
