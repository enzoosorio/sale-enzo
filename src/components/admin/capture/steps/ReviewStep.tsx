"use client";

import { useState } from "react";
import { AlertTriangle, ArrowRight, Check, Circle, ExternalLink } from "lucide-react";
import { DraftPreview } from "@/components/admin/staging/DraftPreview";
import { Section } from "@/components/admin/staging/fields";
import type { PhotoRetouch } from "@/hooks/usePhotoRetouch";
import { roleRank, slotLabel } from "@/lib/capture/photoSlots";
import { isUnprocessed, unprocessedLabel } from "@/lib/capture/photoState";
import { CONFIDENCE, unconfirmedFields } from "@/lib/catalog/confidence";
import { fieldLabels, FIELD_LABEL, stepMissing, stepOfField, WIZARD_STEPS, type StepKey } from "@/lib/capture/wizardSteps";
import { computePendingFields, DEFAULT_GENDER, GENDER_LABELS, type RequiredField } from "@/lib/catalog/schema";
import { orderedDoneImages } from "@/lib/staging/draftToPreview";
import type { DraftImageRow, DraftWithImages } from "@/types/staging";
import { BottomSheet } from "../BottomSheet";
import { ironablePhotos } from "../IronBatch";
import { PhotoCompare } from "../PhotoCompare";

const CHECKLIST = WIZARD_STEPS.filter((s) => s.key !== "review");

const photoLabel = (photo: DraftImageRow) => `${photo.shot_role ? slotLabel(photo.shot_role) : "Foto sin asignar"} (#${photo.position})`;

/** Every photo with something to look at, processed or not, main and slots first. */
const reviewablePhotos = (images: DraftImageRow[]) =>
  images
    .filter((i) => i.original_key || (i.status === "done" && i.cutout_web_key))
    .sort((a, b) => Number(b.is_main) - Number(a.is_main) || roleRank(a.shot_role) - roleRank(b.shot_role) || a.position - b.position);

function photoNotes(photo: DraftImageRow): { text: string; attention: boolean } {
  if (isUnprocessed(photo)) return { text: unprocessedLabel(photo), attention: true };
  const notes = [
    photo.needs_review && "Recorte dudoso",
    photo.ironed_status === "ready" && "Planchado por revisar",
    photo.ironed_status === "accepted" && "Planchado aceptado",
  ].filter(Boolean);
  return { text: notes.join(" · ") || "Ver foto", attention: photo.needs_review || photo.ironed_status === "ready" };
}

/** The suggested value as the owner can judge it here; null when only its own step can show it (ids). */
function suggestedValue(draft: DraftWithImages, key: RequiredField): string | null {
  const value = draft[key];
  if (value === null || key.endsWith("_id")) return null;
  if (key === "price") return `S/ ${Number(value)}`;
  if (key === "condition_score") return `${Number(value)}/10`;
  return String(value);
}

export function ReviewStep({
  draft,
  warnings,
  goTo,
  confirm,
  retouch,
  ironEnabled,
  onChange,
}: {
  draft: DraftWithImages;
  warnings: string[];
  goTo: (step: StepKey) => void;
  /** Accepts an AI suggestion as-is. */
  confirm: (key: RequiredField) => void;
  retouch: PhotoRetouch;
  ironEnabled: boolean;
  onChange: () => void;
}) {
  const [showPreview, setShowPreview] = useState(false);
  const [photoId, setPhotoId] = useState<string | null>(null);
  const photos = reviewablePhotos(draft.images);
  const selectedPhoto = photos.find((photo) => photo.id === photoId);
  const ironable = ironablePhotos(photos);
  const waiting = photos.filter(isUnprocessed).length;
  const done = orderedDoneImages(draft.images).length;
  const published = draft.status === "published";
  const discarded = draft.status === "discarded";
  const locked = published || discarded;

  // Empty ones are already listed as missing.
  const unconfirmed = locked ? [] : unconfirmedFields(draft).filter((key) => draft[key] !== null);
  const optionalPending = locked ? [] : computePendingFields(draft);

  const rows = CHECKLIST.map((s) => ({
    ...s,
    missing: stepMissing(s.key, draft.missing_fields, done),
    unsure: unconfirmed.filter((key) => stepOfField(key) === s.key),
  }));
  const pendingCount = rows.filter((r) => r.missing.length || r.unsure.length).length;

  // The rest of the unsure suggestions (the required ones have their own section above).
  // category_id travels with subcategory_id (one picker), so it is listed once, as the latter.
  const listedAbove = new Set<string>([...unconfirmed, "category_id"]);
  const aiSuggested = Object.keys(draft.field_source)
    .filter((key) => !listedAbove.has(key))
    .filter((key) => draft.field_source[key] === "ai" && (draft.field_confidence[key] ?? 0) < CONFIDENCE.autofill)
    .map((key) => ({
      key,
      label: FIELD_LABEL[key] ?? key,
      confidence: draft.field_confidence[key] ?? 0,
    }));

  return (
    <div className="space-y-8">
      {published && (
        <div className="flex items-center justify-between gap-3 rounded-2xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-900">
          <span>Este producto ya está publicado.</span>
          <a
            href={`/products/${draft.published_product_id}?variant=${draft.published_variant_id}`}
            target="_blank"
            rel="noreferrer"
            className="flex shrink-0 items-center gap-1.5 font-medium underline"
          >
            Ver en la tienda <ExternalLink className="h-4 w-4" />
          </a>
        </div>
      )}
      {discarded && <div className="rounded-2xl border border-gray-200 bg-gray-100 p-4 text-sm text-gray-700">Este borrador está descartado.</div>}

      <Section
        title={pendingCount > 0 ? "Antes de publicar" : waiting > 0 ? "Casi listo" : "Todo listo"}
        subtitle={
          pendingCount === 0
            ? waiting > 0 ? "Solo falta que la PC procese las fotos." : "Revisa la vista previa y publica."
            : `${pendingCount} ${pendingCount === 1 ? "paso necesita" : "pasos necesitan"} algo.`
        }
      >
        <ul className="divide-y divide-gray-100 overflow-hidden rounded-2xl border border-gray-200 bg-white">
          {rows.map((r) => (
            <li key={r.key}>
              <button
                type="button"
                onClick={() => goTo(r.key)}
                className="flex w-full items-start gap-3 px-4 py-3.5 text-left hover:bg-gray-50"
              >
                {r.missing.length === 0 && r.unsure.length === 0 ? (
                  <Check className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600" />
                ) : (
                  <Circle className="mt-0.5 h-5 w-5 shrink-0 text-gray-300" />
                )}
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium text-gray-900">{r.label}</span>
                  {r.missing.length > 0 && <span className="block text-sm text-gray-500">Falta: {r.missing.join(", ")}</span>}
                  {r.unsure.length > 0 && <span className="block text-sm text-amber-700">Por confirmar: {fieldLabels(r.unsure)}</span>}
                </span>
                <ArrowRight className="mt-0.5 h-4 w-4 shrink-0 text-gray-400" />
              </button>
            </li>
          ))}
        </ul>
      </Section>

      {unconfirmed.length > 0 && (
        <Section title="Confirma lo sugerido por la IA" subtitle="Datos obligatorios que la IA puso con poca seguridad. Publicar espera tu visto bueno.">
          <ul className="divide-y divide-amber-100 overflow-hidden rounded-2xl border border-amber-200 bg-amber-50">
            {unconfirmed.map((key) => {
              const value = suggestedValue(draft, key);
              const step = stepOfField(key);
              return (
                <li key={key} className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm">
                  <button type="button" onClick={() => step && goTo(step)} className="min-h-10 min-w-0 flex-1 text-left">
                    <span className="block font-medium text-amber-900">{FIELD_LABEL[key] ?? key}</span>
                    <span className="block truncate text-amber-700">
                      {value ?? "Míralo en su paso"} · {Math.round((draft.field_confidence[key] ?? 0) * 100)}% confianza
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => (value === null ? step && goTo(step) : confirm(key))}
                    className="h-10 shrink-0 rounded-full bg-amber-100 px-4 font-medium text-amber-900 hover:bg-amber-200"
                  >
                    {value === null ? "Revisar" : "Confirmar ✓"}
                  </button>
                </li>
              );
            })}
          </ul>
        </Section>
      )}

      {optionalPending.length > 0 && (
        <Section title="Pendiente, no bloquea" subtitle="Puedes publicar así y completarlo si lo sabes.">
          <ul className="divide-y divide-gray-100 overflow-hidden rounded-2xl border border-gray-200 bg-white">
            {optionalPending.map((key) => {
              const step = stepOfField(key);
              return (
                <li key={key}>
                  <button
                    type="button"
                    onClick={() => step && goTo(step)}
                    className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left text-sm hover:bg-gray-50"
                  >
                    <span className="min-w-0">
                      <span className="block font-medium text-gray-900">{FIELD_LABEL[key] ?? key}</span>
                      {key === "gender" && <span className="block text-gray-500">Se publicará como {GENDER_LABELS[DEFAULT_GENDER]}.</span>}
                      {key === "condition_note" && <span className="block text-gray-500">Hay defectos anotados y ninguna nota para quien compra.</span>}
                    </span>
                    <ArrowRight className="h-4 w-4 shrink-0 text-gray-400" />
                  </button>
                </li>
              );
            })}
          </ul>
        </Section>
      )}

      {warnings.length > 0 && (
        <ul className="space-y-2 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
          {warnings.map((w) => (
            <li key={w} className="flex gap-2">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /> {w}
            </li>
          ))}
        </ul>
      )}

      {photos.length > 0 && (
        <Section
          title="Revisión de fotos"
          subtitle={
            waiting > 0 && !locked
              ? `${waiting} ${waiting === 1 ? "foto espera" : "fotos esperan"} que la PC ${waiting === 1 ? "la procese" : "las procese"}. Publicar espera a que terminen.`
              : "Toca una foto para compararla con su original."
          }
        >
          <ul className="divide-y divide-gray-100 overflow-hidden rounded-2xl border border-gray-200 bg-white">
            {photos.map((photo) => {
              const notes = photoNotes(photo);
              return (
                <li key={photo.id}>
                  <button
                    type="button"
                    onClick={() => setPhotoId(photo.id)}
                    className="flex min-h-11 w-full items-center justify-between gap-3 px-4 py-2.5 text-left text-sm hover:bg-gray-50"
                  >
                    <span className="min-w-0 font-medium text-gray-900">{photoLabel(photo)}</span>
                    <span className={`flex items-center gap-2 text-right text-xs ${notes.attention ? "text-amber-700" : "text-gray-600"}`}>
                      {notes.text}
                      <ArrowRight className="h-4 w-4 shrink-0" />
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </Section>
      )}
      {ironable.length > 0 && (
        <Section title="Planchado de fotos" subtitle="Se hace en el paso Fotos. Aquí solo el resumen.">
          <ul className="space-y-1 text-sm text-gray-700">
            <li>Aceptadas: {ironable.filter((i) => i.ironed_status === "accepted").length}</li>
            <li className={ironable.some((i) => i.ironed_status === "ready") ? "font-medium text-amber-700" : undefined}>
              Por decidir: {ironable.filter((i) => i.ironed_status === "ready").length}
            </li>
            <li>Sin planchar o rechazadas (se usa el recorte): {ironable.filter((i) => i.ironed_status !== "accepted" && i.ironed_status !== "ready").length}</li>
          </ul>
          {!ironEnabled && <p className="mt-2 text-sm text-gray-600">Planchado desactivado en este servidor.</p>}
          <button
            type="button"
            onClick={() => goTo("photos")}
            className="mt-3 flex min-h-11 items-center gap-2 rounded-xl border border-gray-200 px-4 text-sm font-medium text-gray-900"
          >
            Ir a Fotos <ArrowRight className="h-4 w-4" />
          </button>
        </Section>
      )}
      <BottomSheet open={!!selectedPhoto} title={selectedPhoto ? photoLabel(selectedPhoto) : "Foto"} onClose={() => setPhotoId(null)}>
        {selectedPhoto && (
          <PhotoCompare
            key={selectedPhoto.id}
            image={selectedPhoto}
            locked={locked}
            retouch={retouch}
            ironEnabled={ironEnabled}
            onChange={onChange}
          />
        )}
      </BottomSheet>

      {aiSuggested.length > 0 && (
        <Section
          title="Otras sugerencias de la IA"
          subtitle="Se completaron desde las fotos con poca seguridad. Confírmalas o corrígelas en su paso; no bloquean la publicación."
        >
          <ul className="divide-y divide-gray-100 overflow-hidden rounded-2xl border border-amber-200 bg-amber-50">
            {aiSuggested.map((f) => (
              <li key={f.key} className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm">
                <span className="flex min-w-0 items-center gap-2 font-medium text-amber-900">
                  <AlertTriangle className="h-4 w-4 shrink-0" /> {f.label}
                </span>
                <span className="shrink-0 text-xs text-amber-700">{Math.round(f.confidence * 100)}% confianza</span>
              </li>
            ))}
          </ul>
        </Section>
      )}

      <details
        className="group rounded-2xl border border-gray-200 bg-white"
        onToggle={(e) => setShowPreview((e.currentTarget as HTMLDetailsElement).open)}
      >
        <summary className="flex cursor-pointer list-none items-center justify-between px-4 py-3.5 text-sm font-medium text-gray-900 [&::-webkit-details-marker]:hidden">
          Vista previa en la tienda
          <span className="text-xs font-normal text-gray-500 group-open:hidden">Ver</span>
        </summary>
        <div className="border-t border-gray-100 p-4">{showPreview && <DraftPreview draft={draft} />}</div>
      </details>
    </div>
  );
}
