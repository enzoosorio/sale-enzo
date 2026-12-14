"use client";

import Image from "next/image";
import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { Camera, ImagePlus, RotateCw, Trash2 } from "lucide-react";
import toast from "react-hot-toast";
import { assignImageRole } from "@/actions/admin/staging";
import { Section } from "@/components/admin/staging/fields";
import type { useCaptureQueue } from "@/hooks/useCaptureQueue";
import { useOriginalUrl } from "@/hooks/useOriginalUrl";
import { isJobActive, type PhotoRetouch } from "@/hooks/usePhotoRetouch";
import { EXTRA_SLOT, isSingleSlot, MAIN_SLOTS, OPTIONAL_SLOTS, PHOTO_SLOTS, slotLabel, type PhotoSlot } from "@/lib/capture/photoSlots";
import { isUnprocessed, unprocessedLabel } from "@/lib/capture/photoState";
import type { CaptureJob } from "@/lib/capture/queue";
import type { ShotRole } from "@/lib/catalog/schema";
import { mediaUrlStamped } from "@/lib/images/media";
import { shippedKeys } from "@/lib/staging/draftToPreview";
import type { DraftImageRow, DraftWithImages } from "@/types/staging";
import { BottomSheet } from "../BottomSheet";
import { IronBatch, ironablePhotos } from "../IronBatch";
import { PhotoCompare } from "../PhotoCompare";
import { SlotArt } from "../slotArt";

type Item = { kind: "image"; image: DraftImageRow } | { kind: "job"; job: CaptureJob };

const CHECKER = "bg-[repeating-conic-gradient(#f3f4f6_0_25%,#fff_0_50%)] bg-size-[16px_16px]";

interface Props {
  draft: DraftWithImages;
  locked: boolean;
  queue: ReturnType<typeof useCaptureQueue>;
  retouch: PhotoRetouch;
  ironEnabled: boolean;
  onChange: () => void;
}

/**
 * Guided photo capture. Every shot has a named slot with a placeholder showing
 * what to take; photos can also be taken in any order (unassigned) and moved
 * into their slot afterwards. This device only uploads originals: cutouts are
 * made later on the owner's PC.
 */
export function PhotosStep({ draft, locked, queue, retouch, ironEnabled, onChange }: Props) {
  const cameraRef = useRef<HTMLInputElement>(null);
  const galleryRef = useRef<HTMLInputElement>(null);
  const roleRef = useRef<ShotRole | null>(null);
  const [selection, setSelection] = useState<{ imageId: string | null; jobId?: string } | null>(null);
  const [pending, startTransition] = useTransition();
  const { jobs, addFiles, retry, deletePhoto } = queue;

  const activeJobs = jobs.filter((j) => j.status !== "done");
  const jobByImage = new Map(activeJobs.filter((j) => j.imageId).map((j) => [j.imageId as string, j]));
  const imageIds = new Set(draft.images.map((image) => image.id));
  const jobsWithoutImage = activeJobs.filter((j) => !j.imageId || !imageIds.has(j.imageId));

  const itemsFor = (role: ShotRole | null): Item[] => [
    ...draft.images
      .filter((i) => i.shot_role === role)
      .map<Item>((image) => {
        const job = jobByImage.get(image.id);
        return job && image.status !== "done" ? { kind: "job", job } : { kind: "image", image };
      }),
    ...jobsWithoutImage.filter((j) => (j.role ?? null) === role).map<Item>((job) => ({ kind: "job", job })),
  ];

  const pick = (role: ShotRole | null, source: "camera" | "gallery") => {
    roleRef.current = role;
    (source === "camera" ? cameraRef : galleryRef).current?.click();
  };

  const onFiles = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = "";
    const role = roleRef.current;
    roleRef.current = null;
    if (role && isSingleSlot(role) && files.length > 1) {
      void addFiles(files.slice(0, 1), role);
      void addFiles(files.slice(1), null);
    } else {
      void addFiles(files, role);
    }
  };

  const act = (fn: () => Promise<{ success: boolean; error?: string } | void>, refresh = true) => {
    setSelection(null);
    startTransition(async () => {
      try {
        const result = await fn();
        if (result && !result.success) throw new Error(result.error);
        if (refresh) onChange();
      } catch (error) {
        toast.error(error instanceof Error ? error.message : "No se pudo actualizar la foto");
      }
    });
  };

  const sheetJob = activeJobs.find((job) => job.id === selection?.jobId || (selection?.imageId && job.imageId === selection.imageId));
  const sheetImage = draft.images.find((image) => image.id === (sheetJob?.imageId ?? selection?.imageId));
  const sheetRole = sheetImage ? sheetImage.shot_role : (sheetJob?.role ?? null);
  const sheetBusy = isJobActive(sheetImage ? retouch.jobs[sheetImage.id] : undefined);
  const ironable = ironablePhotos(draft.images);
  const unassigned = itemsFor(null);
  const extras = itemsFor("extra");
  const renderTile = (slot: PhotoSlot, item: Item | undefined) => {
    if (!item) {
      return <EmptySlot slot={slot} disabled={locked} onCamera={() => pick(slot.role, "camera")} onGallery={() => pick(slot.role, "gallery")} />;
    }
    if (item.kind === "job") {
      const { job } = item;
      return <JobTile job={job} label={slot.label} disabled={locked || pending} onOpen={() => setSelection({ imageId: job.imageId, jobId: job.id })} />;
    }
    return <PhotoTile image={item.image} label={slot.label} disabled={pending} onOpen={() => setSelection({ imageId: item.image.id })} />;
  };

  return (
    <div className={`space-y-10 ${pending ? "opacity-70 transition-opacity" : ""}`}>
      <Section
        title="Fotos"
        subtitle="Para analizar, sube una foto de frente y una de detalle. Toca una foto para verla, moverla o eliminarla."
      >
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3">
          {MAIN_SLOTS.map((slot) => (
            <div key={slot.role}>{renderTile(slot, itemsFor(slot.role)[0])}</div>
          ))}
        </div>
      </Section>

      {ironable.length > 0 && (
        <Section
          title="Planchado de fotos"
          subtitle="Frente y espalda: selecciona las que quieras, compara cada resultado con su original y acepta o rechaza una por una."
        >
          {ironEnabled ? (
            <IronBatch
              images={ironable}
              retouch={retouch}
              locked={locked}
              onOpen={(imageId) => setSelection({ imageId })}
              onChange={onChange}
            />
          ) : (
            <p className="text-sm text-gray-600">
              Planchado desactivado en este servidor. Define <code>CAPTURE_PROTECTED_IRON=true</code> y <code>GEMINI_API_KEY</code> en las
              variables de entorno y vuelve a desplegar.
            </p>
          )}
          <p className="mt-3 text-xs text-gray-600">
            Las fotos de detalle, etiqueta y defecto no se planchan: se publican tal cual para que los logos, el texto y el desgaste real no cambien.
          </p>
        </Section>
      )}

      <section className="space-y-4">
        <h3 className="text-sm font-medium text-gray-800">
          Opcionales <span className="font-normal text-gray-500">· ayudan a vender</span>
        </h3>
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-4">
          {OPTIONAL_SLOTS.filter((s) => s.role !== "extra").map((slot) => (
            <div key={slot.role}>{renderTile(slot, itemsFor(slot.role)[0])}</div>
          ))}
          {extras.map((item) => (
            <div key={item.kind === "job" ? item.job.id : item.image.id}>{renderTile(EXTRA_SLOT, item)}</div>
          ))}
          {!locked && <div>{renderTile(EXTRA_SLOT, undefined)}</div>}
        </div>
      </section>

      <section className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-sm font-medium text-gray-800">
            Sin asignar <span className="font-normal text-gray-500">· tómalas en cualquier orden</span>
          </h3>
          {!locked && (
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => pick(null, "camera")}
                className="flex items-center gap-1.5 h-10 px-3.5 rounded-xl bg-gray-900 text-white text-sm font-medium"
              >
                <Camera className="w-4 h-4" /> Tomar
              </button>
              <button
                type="button"
                onClick={() => pick(null, "gallery")}
                className="flex h-10 items-center gap-1.5 rounded-xl border border-gray-200 bg-white px-3 text-sm font-medium"
              >
                <ImagePlus className="w-4 h-4" /> Galería
              </button>
            </div>
          )}
        </div>
        {unassigned.length > 0 ? (
          <div className="grid grid-cols-3 gap-3">
            {unassigned.map((item) => {
              const key = item.kind === "job" ? item.job.id : item.image.id;
              const sentinel: PhotoSlot = { role: "extra", label: "Sin asignar", hint: "", need: "optional" };
              return <div key={key}>{renderTile(sentinel, item)}</div>;
            })}
          </div>
        ) : (
          <p className="text-sm text-gray-500">Las fotos que tomes sin casilla aparecen aquí. Tócalas para colocarlas.</p>
        )}
      </section>

      <input ref={cameraRef} type="file" accept="image/*" capture="environment" className="hidden" onChange={onFiles} />
      <input ref={galleryRef} type="file" accept="image/*" multiple className="hidden" onChange={onFiles} />

      <BottomSheet
        open={!!sheetImage || !!sheetJob}
        title={sheetRole ? slotLabel(sheetRole) : "Foto sin asignar"}
        onClose={() => setSelection(null)}
      >
        <div className="space-y-5">
          {!locked && (
            <div className="grid grid-cols-2 gap-2">
              {sheetRole && isSingleSlot(sheetRole) && (
                <>
                  <button type="button" className={photoActionClass} onClick={() => { setSelection(null); pick(sheetRole, "camera"); }}>
                    <Camera className="h-4 w-4" /> Tomar otra
                  </button>
                  <button type="button" className={photoActionClass} onClick={() => { setSelection(null); pick(sheetRole, "gallery"); }}>
                    <ImagePlus className="h-4 w-4" /> Elegir otra
                  </button>
                </>
              )}
              {sheetJob?.status === "failed" && (
                <button type="button" className={photoActionClass} onClick={() => act(() => retry(sheetJob.id), false)}>
                  <RotateCw className="h-4 w-4" /> Reintentar
                </button>
              )}
              <button
                type="button"
                disabled={sheetBusy}
                onClick={() => act(() => deletePhoto(sheetImage?.id ?? sheetJob?.imageId ?? null, sheetJob), false)}
                className="flex min-h-11 items-center justify-center gap-2 rounded-xl border border-rose-200 px-2 text-sm font-medium text-rose-700 disabled:opacity-40"
              >
                <Trash2 className="h-4 w-4" /> Eliminar foto
              </button>
            </div>
          )}
          {sheetJob?.status === "failed" && <p className="text-sm text-rose-700" role="alert">{sheetJob.error}</p>}
          {sheetJob ? (
            <LocalPreview key={sheetJob.id} file={sheetJob.file} />
          ) : sheetImage?.original_key ? (
            <PhotoCompare key={sheetImage.id} image={sheetImage} locked={locked} retouch={retouch} ironEnabled={ironEnabled} onChange={onChange} />
          ) : null}
          {sheetImage && !locked && (
            <div>
              <h3 className="mb-2 text-sm font-medium text-gray-900">Mover a otra casilla</h3>
              <div className="grid grid-cols-2 gap-2">
                {PHOTO_SLOTS.filter((slot) => slot.role !== sheetRole).map((slot) => {
                  const taken = isSingleSlot(slot.role) && draft.images.some((image) => image.shot_role === slot.role);
                  return (
                    <button
                      key={slot.role}
                      type="button"
                      onClick={() => act(() => assignImageRole(draft.id, sheetImage.id, slot.role))}
                      className="flex min-h-11 flex-col items-start justify-center rounded-xl border border-gray-200 px-3.5 py-2 text-left hover:border-gray-400"
                    >
                      <span className="text-sm font-medium text-gray-900">{slot.label}</span>
                      {taken && <span className="text-xs text-gray-500">Intercambiar</span>}
                    </button>
                  );
                })}
                {sheetRole && (
                  <button type="button" onClick={() => act(() => assignImageRole(draft.id, sheetImage.id, null))} className={photoActionClass}>
                    Sin asignar
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      </BottomSheet>
    </div>
  );
}

const photoActionClass = "flex min-h-11 items-center justify-center gap-2 rounded-xl border border-gray-200 px-2 text-sm font-medium text-gray-900";

function EmptySlot({
  slot,
  disabled,
  onCamera,
  onGallery,
}: {
  slot: PhotoSlot;
  disabled: boolean;
  onCamera: () => void;
  onGallery: () => void;
}) {
  return (
    <div className="flex min-h-44 flex-col justify-between gap-2 rounded-2xl border-2 border-dashed border-gray-300 bg-white p-2.5 text-center">
      <div className="flex flex-1 flex-col items-center justify-center gap-1 text-gray-400">
        <SlotArt role={slot.role} className="h-12 w-12" />
        <p className="text-sm font-medium text-gray-800">{slot.label}</p>
        <p className="text-xs leading-snug text-gray-500">{slot.hint}</p>
      </div>
      {!disabled && (
        <div className="grid grid-cols-2 gap-1.5">
          <button type="button" onClick={onCamera} aria-label={`Tomar foto de ${slot.label.toLowerCase()}`} className="flex min-h-11 flex-col items-center justify-center gap-0.5 rounded-xl bg-gray-900 text-xs text-white">
            <Camera className="h-4 w-4" /> Cámara
          </button>
          <button type="button" onClick={onGallery} aria-label={`Elegir foto de ${slot.label.toLowerCase()} de la galería`} className="flex min-h-11 flex-col items-center justify-center gap-0.5 rounded-xl bg-gray-100 text-xs text-gray-800">
            <ImagePlus className="h-4 w-4" /> Galería
          </button>
        </div>
      )}
    </div>
  );
}

function PhotoTile({
  image,
  label,
  disabled,
  onOpen,
}: {
  image: DraftImageRow;
  label: string;
  disabled: boolean;
  onOpen: () => void;
}) {
  // What ships: the accepted ironed rendition, else the plain cutout. The stamp defeats the
  // immutable cache when a cutout was redone in place.
  const shipped = shippedKeys(image);
  const src = mediaUrlStamped(shipped.web, image.ironed_status === "accepted" ? `v${image.ironed_version}` : `${image.bytes_web ?? ""}-${image.bg_provider ?? ""}`);
  // Until the PC processes it, the photo is shown as it was taken.
  const waiting = isUnprocessed(image);
  const original = useOriginalUrl(image.id, image.original_key, waiting);
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onOpen}
      aria-label={`${label}${waiting ? `: ${unprocessedLabel(image)}` : ""}. Ver, cambiar o mover`}
      className={`relative block aspect-4/5 w-full overflow-hidden rounded-2xl border ${waiting ? "bg-gray-100" : CHECKER} ${
        image.shot_role === "front" ? "border-gray-900 ring-1 ring-gray-900" : "border-gray-200"
      }`}
    >
      {waiting && original.url ? (
        // eslint-disable-next-line @next/next/no-img-element -- private original behind a short-lived signed URL
        <img src={original.url} alt={label} onError={original.fail} className="absolute inset-0 h-full w-full object-cover" />
      ) : src && image.status === "done" ? (
        <Image src={src} alt={label} fill sizes="(min-width: 640px) 200px, 45vw" className="object-contain" />
      ) : (
        <span className="absolute inset-0 grid place-items-center p-2 text-center text-xs text-gray-500">
          {waiting ? (original.failed ? "Original guardado" : "Cargando…") : image.status === "failed" ? image.error ?? "No se pudo subir" : "Subida pendiente"}
        </span>
      )}
      {waiting && (
        <span
          className={`absolute left-2 right-2 top-2 mx-auto w-fit rounded-md px-1.5 py-1 text-center text-[11px] font-medium leading-tight ${
            image.status === "failed" ? "bg-rose-100 text-rose-900" : "bg-white/95 text-gray-800"
          }`}
        >
          {unprocessedLabel(image)}
        </span>
      )}
      <span className="absolute bottom-2 left-2 rounded-full bg-white/90 px-2.5 py-1 text-xs font-medium text-gray-800 backdrop-blur">
        {label}
      </span>
      {image.status === "done" && image.needs_review && (
        <span className="absolute right-2 top-2 rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-900">
          Revisar recorte
        </span>
      )}
      {image.status === "done" && !image.needs_review && image.ironed_status === "accepted" && (
        <span className="absolute right-2 top-2 rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-medium text-emerald-900">
          Planchada
        </span>
      )}
      {image.status === "done" && image.ironed_status === "ready" && (
        <span className="absolute right-2 top-2 rounded-full bg-sky-100 px-2 py-0.5 text-[11px] font-medium text-sky-900">
          Planchada lista
        </span>
      )}
    </button>
  );
}

function JobTile({ job, label, disabled, onOpen }: { job: CaptureJob; label: string; disabled: boolean; onOpen: () => void }) {
  const thumb = useObjectUrl(job.file);
  const labelText = job.status === "failed" ? "No se pudo subir" : job.status === "processing" ? "Subiendo original" : "En cola para subir";

  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onOpen}
      aria-label={`${label}: ${labelText}. Ver opciones`}
      className="relative block aspect-4/5 w-full overflow-hidden rounded-2xl border border-dashed border-gray-300 bg-white"
    >
      {thumb && (
        // eslint-disable-next-line @next/next/no-img-element -- local blob preview
        <img src={thumb} alt="" onError={(event) => { event.currentTarget.hidden = true; }} className="absolute inset-0 h-full w-full object-cover" />
      )}
      <span className="absolute right-2 left-2 top-2 mx-auto w-fit rounded-md bg-white/95 px-1.5 py-1 text-xs font-medium text-gray-800">
        {labelText}
      </span>
      <span className="absolute bottom-2 left-2 rounded-full bg-white/95 px-2.5 py-1 text-xs font-medium text-gray-800">
        {label}
      </span>
    </button>
  );
}

function LocalPreview({ file }: { file: Blob }) {
  const src = useObjectUrl(file);
  const [failed, setFailed] = useState(false);
  if (!src || failed) return <p className="text-sm text-gray-500">La vista previa de esta foto no está disponible.</p>;
  // eslint-disable-next-line @next/next/no-img-element -- local blob preview
  return <img src={src} alt="Foto seleccionada" onError={() => setFailed(true)} className="max-h-[55vh] w-full rounded-2xl bg-gray-100 object-contain" />;
}

function useObjectUrl(blob: Blob | null) {
  const url = useMemo(() => (blob ? URL.createObjectURL(blob) : null), [blob]);
  useEffect(
    () => () => {
      if (url) URL.revokeObjectURL(url);
    },
    [url],
  );
  return url;
}
