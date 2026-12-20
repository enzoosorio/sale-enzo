"use client";

import { useState, useTransition } from "react";
import { Check, Loader2, Sparkles, X } from "lucide-react";
import { decideIroned } from "@/actions/admin/staging";
import { isJobActive, type PhotoRetouch } from "@/hooks/usePhotoRetouch";
import { IronModelSelect } from "./IronModelSelect";
import { slotLabel } from "@/lib/capture/photoSlots";
import { photoTreatment } from "@/lib/capture/photoState";
import { mediaUrlStamped } from "@/lib/images/media";
import { BATCH_SIZE } from "@/lib/retouch/ironQueue";
import { ironBlockReason } from "@/lib/retouch/rules";
import type { DraftImageRow } from "@/types/staging";
import { IRON_STATE_LABEL } from "./PhotoCompare";

const CHECKER = "bg-[repeating-conic-gradient(#f3f4f6_0_25%,#fff_0_50%)] bg-size-[16px_16px]";

/** Garment shots (front, back) that have a cutout; close-ups are never ironed. */
export const ironablePhotos = (images: DraftImageRow[]) =>
  images.filter((i) => photoTreatment(i.shot_role) === "cutout" && i.status === "done" && !!i.cutout_key);

const label = (image: DraftImageRow) => `${image.shot_role ? slotLabel(image.shot_role) : "Foto"} (#${image.position})`;

function statusOf(image: DraftImageRow, retouch: PhotoRetouch): { text: string; tone: string } {
  const job = retouch.jobs[image.id];
  if (job?.kind === "iron") {
    return { text: job.state === "failed" ? "Falló" : IRON_STATE_LABEL[job.state], tone: job.state === "failed" ? "bg-rose-100 text-rose-900" : "bg-sky-100 text-sky-900" };
  }
  if (image.ironed_status === "accepted") return { text: "Aceptada", tone: "bg-emerald-100 text-emerald-900" };
  if (image.ironed_status === "ready") return { text: "Lista para decidir", tone: "bg-amber-100 text-amber-900" };
  if (image.ironed_status === "rejected") return { text: "Rechazada · se usa el recorte", tone: "bg-gray-100 text-gray-700" };
  if (image.ironed_status === "failed") return { text: "Falló", tone: "bg-rose-100 text-rose-900" };
  return { text: "Sin planchar", tone: "bg-gray-100 text-gray-700" };
}

/**
 * Iron several garment photos at once and decide each result on its own.
 * Nothing here publishes: only a photo the owner accepts ships, the original is never touched.
 */
export function IronBatch({
  images,
  retouch,
  locked,
  onOpen,
  onChange,
  decideFn = decideIroned,
}: {
  images: DraftImageRow[];
  retouch: PhotoRetouch;
  locked: boolean;
  onOpen: (imageId: string) => void;
  onChange: () => void;
  /** Replaceable so the grid can be exercised without the database. */
  decideFn?: typeof decideIroned;
}) {
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [deciding, startDecide] = useTransition();

  const canIron = (image: DraftImageRow) =>
    !locked && ironBlockReason(image) === null && !isJobActive(retouch.jobs[image.id]);
  const chosen = images.filter((i) => selected.has(i.id) && canIron(i));

  const toggle = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  const send = () => {
    const batch = chosen;
    setSelected(new Set());
    void retouch.ironMany(batch);
  };

  const decide = (image: DraftImageRow, decision: "accepted" | "rejected") =>
    startDecide(async () => {
      const result = await decideFn(image.id, image.ironed_version, decision);
      setErrors((prev) => {
        const next = { ...prev };
        if (result.success) delete next[image.id];
        else next[image.id] = result.error;
        return next;
      });
      if (result.success) onChange();
    });

  if (images.length === 0) return null;
  const selectable = images.filter(canIron);

  return (
    <div className="space-y-3">
      {!locked && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => setSelected(selected.size === selectable.length ? new Set() : new Set(selectable.map((i) => i.id)))}
            disabled={selectable.length === 0}
            className="min-h-10 rounded-full border border-gray-200 px-4 text-xs font-medium text-gray-700 disabled:opacity-40"
          >
            {selected.size === selectable.length && selectable.length > 0 ? "Quitar selección" : "Seleccionar todas"}
          </button>
          <button
            type="button"
            disabled={chosen.length === 0}
            onClick={send}
            className="flex min-h-10 items-center gap-2 rounded-xl bg-gray-900 px-4 text-sm font-medium text-white disabled:opacity-40"
          >
            <Sparkles className="h-4 w-4" /> Planchar {chosen.length > 0 ? chosen.length : ""} {chosen.length === 1 ? "foto" : "fotos"}
          </button>
        </div>
      )}
      {!locked && (
        <IronModelSelect model={retouch.model} models={retouch.models} onChange={retouch.setModel} />
      )}
      {!locked && (
        <p className="text-xs text-gray-600">
          Se envían en tandas de {BATCH_SIZE}, en paralelo: si una falla, las demás siguen.{" "}
          {retouch.model === "qwen-local"
            ? "La guía sale de la GPU de este equipo; Gemini solo marca las zonas que no se tocan."
            : "Cada una usa Gemini y cuesta."}{" "}
          Nada se publica sin que aceptes cada resultado.
        </p>
      )}

      <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        {images.map((image) => {
          const status = statusOf(image, retouch);
          const job = retouch.jobs[image.id];
          const working = isJobActive(job);
          const ready = image.ironed_status === "ready" && !!image.ironed_web_key && !working;
          const thumb = ready || image.ironed_status === "accepted" ? image.ironed_web_key : image.cutout_web_key;
          const src = mediaUrlStamped(thumb, `v${image.ironed_version}-${image.bytes_web ?? ""}`);
          const reason = ironBlockReason(image);
          const checkable = canIron(image);
          return (
            <li key={image.id} className="space-y-2 rounded-2xl border border-gray-200 bg-white p-2">
              <div className="relative">
                <button
                  type="button"
                  onClick={() => onOpen(image.id)}
                  aria-label={`Comparar ${label(image)} con su original`}
                  className={`relative block aspect-4/5 w-full overflow-hidden rounded-xl ${CHECKER}`}
                >
                  {src && (
                    // eslint-disable-next-line @next/next/no-img-element -- stored rendition, exact file
                    <img src={src} alt={label(image)} className="absolute inset-0 h-full w-full object-contain" />
                  )}
                  {working && (
                    <span className="absolute inset-0 grid place-items-center bg-white/70" aria-live="polite">
                      <Loader2 className="h-5 w-5 animate-spin" />
                    </span>
                  )}
                </button>
                {checkable && (
                  <label className="absolute left-2 top-2 grid h-9 w-9 cursor-pointer place-items-center rounded-full bg-white/90">
                    <input
                      type="checkbox"
                      checked={selected.has(image.id)}
                      onChange={() => toggle(image.id)}
                      aria-label={`Seleccionar ${label(image)}`}
                      className="h-5 w-5 accent-gray-900"
                    />
                  </label>
                )}
              </div>
              <div className="space-y-1">
                <p className="text-xs font-medium text-gray-900">{label(image)}</p>
                <p className={`w-fit rounded-md px-1.5 py-0.5 text-[11px] font-medium ${status.tone}`}>{status.text}</p>
                {job?.state === "failed" && job.message && (
                  <p className="text-[11px] text-rose-700" role="alert">
                    {job.message}
                  </p>
                )}
                {errors[image.id] && (
                  <p className="text-[11px] text-rose-700" role="alert">
                    {errors[image.id]}
                  </p>
                )}
                {!checkable && !working && reason && image.ironed_status === "none" && <p className="text-[11px] text-gray-500">{reason}</p>}
              </div>
              {!locked && ready && (
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    disabled={deciding || !image.ironed_check?.protected}
                    onClick={() => decide(image, "accepted")}
                    className="flex min-h-10 items-center justify-center gap-1 rounded-lg border border-gray-900 text-xs font-medium text-gray-900 disabled:opacity-40"
                  >
                    <Check className="h-4 w-4" /> Aceptar
                  </button>
                  <button
                    type="button"
                    disabled={deciding}
                    onClick={() => decide(image, "rejected")}
                    className="flex min-h-10 items-center justify-center gap-1 rounded-lg border border-gray-200 text-xs font-medium text-gray-800 disabled:opacity-40"
                  >
                    <X className="h-4 w-4" /> Rechazar
                  </button>
                </div>
              )}
              {!locked && image.ironed_status === "accepted" && (
                <button
                  type="button"
                  disabled={deciding}
                  onClick={() => decide(image, "rejected")}
                  className="min-h-10 w-full rounded-lg border border-gray-200 text-xs font-medium text-gray-800 disabled:opacity-40"
                >
                  Volver al recorte
                </button>
              )}
              {!locked && job?.state === "failed" && job.kind === "iron" && (
                <button
                  type="button"
                  onClick={() => {
                    retouch.dismiss(image.id);
                    void retouch.iron(image);
                  }}
                  disabled={reason !== null}
                  className="min-h-10 w-full rounded-lg border border-gray-200 text-xs font-medium text-gray-800 disabled:opacity-40"
                >
                  Reintentar
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
