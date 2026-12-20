"use client";

import { useRef, useState, useTransition } from "react";
import { useGSAP } from "@gsap/react";
import gsap from "gsap";
import { Loader2, RotateCw, Sparkles } from "lucide-react";
import { decideIroned, resetIronAttempts } from "@/actions/admin/staging";
import { useOriginalUrl } from "@/hooks/useOriginalUrl";
import { isJobActive, type PhotoRetouch } from "@/hooks/usePhotoRetouch";
import type { IronJobState } from "@/lib/retouch/ironQueue";
import type { CutoutReason } from "@/lib/capture/imageOps";
import type { IronCheckReason } from "@/lib/capture/ironCheck";
import { isUnprocessed, photoTreatment, unprocessedLabel } from "@/lib/capture/photoState";
import { mediaUrlStamped } from "@/lib/images/media";
import { ironAttemptsLeft, ironBlockReason, MAX_IRON_GENERATIONS } from "@/lib/retouch/rules";
import { IronModelSelect } from "./IronModelSelect";
import type { DraftImageRow } from "@/types/staging";

gsap.registerPlugin(useGSAP);

type Tab = "original" | "cutout" | "ironed" | "changes";

export const CUTOUT_REASON_LABEL: Record<CutoutReason, string> = {
  empty: "No se detectó la prenda",
  tiny: "La prenda quedó muy pequeña",
  nothing_removed: "No se quitó el fondo",
  mostly_kept: "Casi todo el fondo sigue ahí",
  touches_edges: "La prenda toca los bordes",
  fragmented: "Quedaron restos sueltos",
  soft_mask: "Bordes borrosos o con sombra",
  backdrop_left: "Queda fondo verde dentro de la foto",
};

const IRON_REASON_LABEL: Record<IronCheckReason, string> = {
  aspect: "La silueta cambió",
  palette: "Los colores cambiaron",
  cutout: "El recorte de la planchada es dudoso",
};

const BUSY_LABEL = { iron: "Generando planchado protegido…", recut: "Enviando a la PC…" } as const;

/** Per-photo ironing state, in the owner's words. */
export const IRON_STATE_LABEL: Record<IronJobState, string> = {
  queued: "En cola",
  running: BUSY_LABEL.iron,
  waiting: "Gemini al límite, reintentando…",
  failed: "Falló",
};

const CHECKER = "bg-[repeating-conic-gradient(#f3f4f6_0_25%,#fff_0_50%)] bg-size-[16px_16px]";

/** What happens next to a photo the PC hasn't finished. */
function waitingText(image: DraftImageRow): string {
  if (image.status === "failed") return image.error ?? "La PC no pudo procesarla.";
  if (image.status === "processing") return "La PC la está procesando.";
  const next =
    photoTreatment(image.shot_role) === "cutout"
      ? "El recorte se hace en la PC"
      : "La PC la optimiza para la web, sin recortarla";
  const previous = image.cutout_web_key ? " La versión anterior se reemplaza." : "";
  return `El original está guardado. ${next}; publicar espera a que termine.${previous}`;
}

interface Props {
  image: DraftImageRow;
  locked: boolean;
  retouch: PhotoRetouch;
  ironEnabled: boolean;
  onChange: () => void;
}

/**
 * Before / after for one photo: the untouched original, the plain rendition and,
 * for garment shots, the protected ironing with its checks and the owner's
 * decision. The ironed version only ships once accepted here.
 */
export function PhotoCompare({ image, locked, retouch, ironEnabled, onChange }: Props) {
  const waiting = isUnprocessed(image);
  // Close-ups (detail, label, defect) ship as taken: nothing to cut out or iron.
  // A close-up with visible backdrop is cut out anyway (framing kept); it just never gets ironed.
  const closeUp = photoTreatment(image.shot_role) === "web-only";
  const webOnly = closeUp && !(image.status === "done" && !!image.bg_provider);
  const defaultTab: Tab = waiting || !image.cutout_web_key ? "original" : !closeUp && image.ironed_status === "ready" ? "ironed" : "cutout";
  // The owner's pick only holds while the photo doesn't change: a new rendition resets the view to "what to look at next".
  const stateKey = `${image.status}-${image.ironed_version}-${webOnly}`;
  const [pick, setPick] = useState<{ tab: Tab; stateKey: string } | null>(null);
  const tab: Tab = pick && pick.stateKey === stateKey ? pick.tab : defaultTab;
  const setTab = (t: Tab) => setPick({ tab: t, stateKey });
  // The signed URL is minted only when the owner is looking at the original.
  const original = useOriginalUrl(image.id, image.original_key, tab === "original");
  const [zoom, setZoom] = useState(false);
  const [decisionError, setDecisionError] = useState<string | null>(null);
  const [deciding, startDecide] = useTransition();
  const stageRef = useRef<HTMLDivElement>(null);

  const job = retouch.jobs[image.id];
  const mine = isJobActive(job) ? job : null;
  // Only this photo's own work blocks its buttons; other photos keep running independently.
  const busy = mine !== null;
  const ironable = !closeUp && !waiting;
  const hasIroned = ironable && !!image.ironed_web_key && ["ready", "accepted", "rejected"].includes(image.ironed_status);
  const blocked = ironBlockReason(image) ?? (!image.cutout_key ? "La foto necesita un recorte." : null);
  const left = ironAttemptsLeft(image);

  useGSAP(
    () => {
      const mm = gsap.matchMedia();
      mm.add("(prefers-reduced-motion: no-preference)", () => {
        gsap.fromTo(stageRef.current, { opacity: 0.25 }, { opacity: 1, duration: 0.22, ease: "power2.out", clearProps: "opacity" });
      });
      return () => mm.revert();
    },
    { dependencies: [tab], scope: stageRef },
  );

  const stamp = `${image.bytes_web ?? ""}-${image.bg_provider ?? ""}`;
  const cutout = mediaUrlStamped(image.cutout_web_key, stamp);
  const ironed = mediaUrlStamped(image.ironed_web_key, `v${image.ironed_version}`);
  const canHighlight = hasIroned && !!image.ironed_check?.protected && !!cutout;
  const src = tab === "original" ? original.url : tab === "ironed" ? ironed : cutout;

  const resetAttempts = () =>
    startDecide(async () => {
      setDecisionError(null);
      const result = await resetIronAttempts(image.id);
      if (!result.success) {
        setDecisionError(result.error);
        return;
      }
      onChange();
    });

  const decide = (decision: "accepted" | "rejected") =>
    startDecide(async () => {
      setDecisionError(null);
      const result = await decideIroned(image.id, image.ironed_version, decision);
      if (!result.success) {
        setDecisionError(result.error);
        return;
      }
      onChange();
    });

  const tabs: { key: Tab; label: string; disabled: boolean }[] = [
    { key: "original", label: "Original", disabled: !image.original_key },
    { key: "cutout", label: webOnly ? "Versión web" : "Recorte", disabled: !image.cutout_web_key },
  ];
  if (!closeUp) tabs.push({ key: "ironed", label: "Planchada", disabled: !hasIroned });
  if (canHighlight) tabs.push({ key: "changes", label: "Cambios", disabled: false });
  const cutoutReasons = image.cutout_quality?.verdict !== "ok" ? (image.cutout_quality?.reasons ?? []) : [];

  return (
    <div className="space-y-3">
      <div role="group" aria-label="Versión de la foto" className="flex gap-1 rounded-xl bg-gray-100 p-1">
        {tabs.map((t) => (
          <button
            key={t.key}
            type="button"
            aria-pressed={tab === t.key}
            disabled={t.disabled}
            onClick={() => setTab(t.key)}
            className={`min-h-10 flex-1 rounded-lg text-xs font-medium transition-colors disabled:opacity-40 sm:text-sm ${
              tab === t.key ? "bg-white text-gray-900 shadow-sm" : "text-gray-600"
            }`}
          >
            {t.label}
            {t.key === "ironed" && hasIroned && image.ironed_status === "accepted" && " ✓"}
          </button>
        ))}
      </div>

      <div className="relative">
        <div
          ref={stageRef}
          aria-label={zoom ? "Foto ampliada. Desplázate para ver los detalles." : undefined}
          tabIndex={zoom ? 0 : undefined}
          className={`relative aspect-4/5 w-full rounded-2xl border border-gray-200
            ${zoom ? "overflow-auto" : "overflow-hidden"}
            ${tab === "changes" ? "bg-black" : tab === "original" ? "bg-gray-50" : CHECKER}`}
        >
          <div className={`relative aspect-4/5 ${zoom ? "w-[200%]" : "w-full"} ${tab === "changes" ? "isolate bg-black brightness-[3]" : ""}`}>
            {src ? (
              // eslint-disable-next-line @next/next/no-img-element -- compare view shows the exact stored file
              <img
                src={src}
                alt={tabs.find((t) => t.key === tab)?.label}
                onError={tab === "original" ? original.fail : undefined}
                className="absolute inset-0 h-full w-full object-contain"
              />
            ) : (
              <span className="absolute inset-0 grid place-items-center text-sm text-gray-500">
                {tab === "original" && (original.failed || !image.original_key) ? "No se pudo cargar el original" : "Cargando…"}
              </span>
            )}
            {tab === "changes" && ironed && (
              // eslint-disable-next-line @next/next/no-img-element -- blend the stored rendition over the stored cutout
              <img src={ironed} alt="" className="absolute inset-0 h-full w-full object-contain mix-blend-difference" />
            )}
          </div>
        </div>
        {mine && (
          <div className="absolute inset-0 grid place-items-center bg-white/70 text-sm font-medium text-gray-800" aria-live="polite">
            <span className="flex items-center gap-2">
              <Loader2 className="h-4 w-4 animate-spin" />
              {mine.kind === "iron" ? IRON_STATE_LABEL[mine.state] : BUSY_LABEL.recut}
            </span>
          </div>
        )}
      </div>
      <div className="flex items-center justify-between gap-3">
        {tab === "changes" && <p className="text-xs text-gray-600">Las zonas claras muestran dónde cambió la iluminación.</p>}
        <button
          type="button"
          disabled={!src}
          aria-pressed={zoom}
          onClick={() => setZoom((value) => !value)}
          className="ml-auto min-h-10 shrink-0 rounded-full border border-gray-200 px-4 text-xs font-medium text-gray-700 disabled:opacity-40"
        >
          {zoom ? "Tamaño normal" : "Ampliar 2×"}
        </button>
      </div>

      {waiting && (
        <div
          className={`rounded-xl border px-3 py-2 text-xs ${
            image.status === "failed" ? "border-rose-200 bg-rose-50 text-rose-900" : "border-sky-200 bg-sky-50 text-sky-900"
          }`}
        >
          <p className="font-medium">{unprocessedLabel(image)}</p>
          <p className="mt-0.5">{waitingText(image)}</p>
        </div>
      )}
      {webOnly && !waiting && <p className="text-xs text-gray-600">Se publica tal como se tomó: el fondo no se ve o no se pudo quitar. Sin planchado.</p>}
      {closeUp && !webOnly && !waiting && (
        <p className="text-xs text-gray-600">Recorte con el encuadre original. Amplía y compara con el original: ningún píxel del logo debe faltar. Sin planchado.</p>
      )}

      {!webOnly && !waiting && (cutoutReasons.length > 0 || image.needs_review) && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
          <p className="font-medium">Revisa el recorte</p>
          {cutoutReasons.length > 0 && (
            <ul className="mt-0.5 list-inside list-disc">
              {(cutoutReasons as CutoutReason[]).map((r) => (
                <li key={r}>{CUTOUT_REASON_LABEL[r] ?? r}</li>
              ))}
            </ul>
          )}
        </div>
      )}

      {hasIroned && image.ironed_check && image.ironed_check.verdict !== "ok" && (
        <div
          className={`rounded-xl border px-3 py-2 text-xs ${
            image.ironed_check.verdict === "failed" ? "border-rose-200 bg-rose-50 text-rose-900" : "border-amber-200 bg-amber-50 text-amber-900"
          }`}
        >
          <p className="font-medium">La IA pudo haber cambiado la prenda</p>
          <ul className="mt-0.5 list-inside list-disc">
            {(image.ironed_check.reasons as IronCheckReason[]).map((r) => (
              <li key={r}>{IRON_REASON_LABEL[r] ?? r}</li>
            ))}
          </ul>
          <p className="mt-1">Compárala con el recorte antes de usarla.</p>
        </div>
      )}

      {job?.state === "failed" && (
        <p className="text-sm text-rose-600" role="alert">
          {job.message}
        </p>
      )}
      {decisionError && <p className="text-sm text-rose-600" role="alert">{decisionError}</p>}

      {!locked && (
        <div className="space-y-2">
          {ironEnabled && ironable && (
            <>
              <IronModelSelect model={retouch.model} models={retouch.models} onChange={retouch.setModel} disabled={busy || deciding} />
              <button
                type="button"
                disabled={busy || deciding || blocked !== null}
                onClick={() => void retouch.iron(image)}
                className="flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-gray-900 text-sm font-medium text-white disabled:opacity-40"
              >
                <Sparkles className="h-4 w-4" /> {image.ironed_version === 0 ? "Planchar con IA" : "Planchar de nuevo"}
              </button>
              {image.ironed_version > 0 && (
                <button
                  type="button"
                  disabled={busy || deciding || blocked !== null}
                  onClick={() => void retouch.iron(image, "strong")}
                  className="flex min-h-10 w-full items-center justify-center rounded-xl border border-gray-200 text-xs font-medium text-gray-800 disabled:opacity-40"
                >
                  Reintento más fuerte (H+)
                </button>
              )}
              <p className="text-xs text-gray-600">
                {blocked ?? `Intentos disponibles: ${left}. ${retouch.model === "qwen-local" ? "La guía sale de la GPU de este equipo." : "Gemini cobra por el procesamiento."}`}
              </p>
              {image.ironed_version > 0 && left < MAX_IRON_GENERATIONS && (
                <button
                  type="button"
                  disabled={busy || deciding}
                  onClick={resetAttempts}
                  className="flex min-h-10 w-full items-center justify-center rounded-xl border border-gray-200 text-xs font-medium text-gray-800 disabled:opacity-40"
                >
                  Reiniciar intentos
                </button>
              )}
            </>
          )}

          {hasIroned && (
            <div className="flex flex-wrap gap-2">
              {image.ironed_status !== "accepted" && image.ironed_check?.protected && (
                <button
                  type="button"
                  disabled={busy || deciding || (tab !== "ironed" && tab !== "changes")}
                  onClick={() => decide("accepted")}
                  className="min-h-11 flex-1 rounded-xl border border-gray-900 px-3 text-sm font-medium text-gray-900 disabled:opacity-40"
                >
                  Aceptar planchado
                </button>
              )}
              {image.ironed_status !== "rejected" && (
                <button
                  type="button"
                  disabled={busy || deciding}
                  onClick={() => decide("rejected")}
                  className="min-h-11 flex-1 rounded-xl border border-gray-200 px-3 text-sm font-medium disabled:opacity-40"
                >
                  Usar el recorte
                </button>
              )}
            </div>
          )}

          {image.original_key && (image.status === "failed" || image.status === "done") && (
            <>
              <button
                type="button"
                disabled={busy || deciding}
                onClick={() => void retouch.recut(image)}
                className="flex min-h-11 w-full items-center justify-center gap-2 rounded-xl border border-gray-200 text-sm text-gray-700 disabled:opacity-40"
              >
                <RotateCw className="h-4 w-4" /> {image.status === "failed" ? "Reintentar en la PC" : "Volver a recortar en la PC"}
              </button>
              {image.status === "done" && (
                <p className="text-xs text-gray-500">
                  La foto queda pendiente hasta que la PC la procese. Si sigue mal, repítela sobre un fondo que contraste.
                </p>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
