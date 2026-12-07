"use client";

import Link from "next/link";
import { Suspense, useCallback, useEffect, useRef, useState, useTransition } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import toast from "react-hot-toast";
import { useGSAP } from "@gsap/react";
import gsap from "gsap";
import { ArrowLeft, ArrowRight, Loader2, Rocket, Sparkles } from "lucide-react";
import { createDraft, updateDraft, type DraftUpdate } from "@/actions/admin/staging";
import type { FieldTone } from "@/components/admin/staging/fields";
import { blankDraft, isSaved } from "@/lib/capture/blankDraft";
import { hasRequiredOriginals, isSingleSlot, ORIGINALS_HINT } from "@/lib/capture/photoSlots";
import { isUnprocessed } from "@/lib/capture/photoState";
import { driveImportSource, IMPORT_INCOMPLETE } from "@/lib/ingest/importSource";
import { parseStep, stepOfField, stepStatus, WIZARD_STEPS, type StepKey, type StepStatus } from "@/lib/capture/wizardSteps";
import { CONFIDENCE, legacyConfidenceKey, LEGACY_UNCERTAIN_BELOW, unconfirmedFields } from "@/lib/catalog/confidence";
import { MIN_DONE_IMAGES, type DraftFields } from "@/lib/catalog/schema";
import { orderedDoneImages } from "@/lib/staging/draftToPreview";
import { useCaptureQueue } from "@/hooks/useCaptureQueue";
import { usePhotoAnalysis, type PhotoAnalysisMeta } from "@/hooks/usePhotoAnalysis";
import { usePhotoRetouch } from "@/hooks/usePhotoRetouch";
import type { DraftImageRow, DraftWithImages } from "@/types/staging";
import { MoreMenu } from "./MoreMenu";
import { PhotosStep } from "./steps/PhotosStep";
import { PriceStep } from "./steps/PriceStep";
import { ProductStep } from "./steps/ProductStep";
import { ReviewStep } from "./steps/ReviewStep";
import { VariantStep } from "./steps/VariantStep";
import type { CaptureContext, StepProps } from "./types";
import { useDraftActions } from "./useDraftActions";
import { VoiceFab } from "./VoiceFab";
import { WizardStepper } from "./WizardStepper";

gsap.registerPlugin(useGSAP);

/** What the voice toast calls each field it just filled in. */
const CHANGE_LABEL: Partial<Record<keyof DraftFields, string>> = {
  name: "nombre",
  brand: "marca",
  subcategory_id: "categoría",
  size: "talla",
  gender: "género",
  fit: "fit",
  fits_like_min: "calce",
  metadata: "detalles",
  tags: "tags",
  condition_score: "estado",
  price: "precio",
  defects: "defectos",
};

interface Props {
  /** null = nothing exists yet; the draft is created on the first real input */
  draft: DraftWithImages | null;
  context: Promise<CaptureContext>;
  /** Protected ironing is switched on for this deployment. */
  ironEnabled: boolean;
}

/** Updates query params in place (no navigation, no remount). */
function setUrlParams(params: Record<string, string>) {
  const url = new URL(window.location.href);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  window.history.replaceState(null, "", url.pathname + url.search);
}

/**
 * Step-by-step capture: Fotos → Producto → Variante → Precio → Revisar.
 * Nothing is flagged as missing until you've passed a step, navigation is never
 * blocked, and the dictation button stays reachable on every step.
 * Opening the wizard creates nothing: the draft row appears with the first photo,
 * dictation or edited field (see ensureDraft).
 */
export function CaptureWizard({ draft: initial, context, ironEnabled }: Props) {
  const router = useRouter();
  const searchParams = useSearchParams();
  // Server re-renders hand us a fresh promise after every save; keep the first (already resolved) one.
  const [contextPromise] = useState(context);
  const [draft, setDraft] = useState<DraftWithImages>(() => initial ?? blankDraft());
  const [saving, startSaving] = useTransition();
  const [warnings, setWarnings] = useState<string[]>(
    ((initial?.ai_raw as { warnings?: string[] } | null)?.warnings ?? []).filter(Boolean),
  );
  const locked = draft.status === "published" || draft.status === "discarded";
  const startsInReview = !!initial && initial.status !== "capturing";

  const [step, setStep] = useState<StepKey>(() => parseStep(searchParams.get("step")) ?? (startsInReview ? "review" : "photos"));
  const [seen, setSeen] = useState<ReadonlySet<StepKey>>(() => new Set(startsInReview ? WIZARD_STEPS.map((s) => s.key) : []));
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const draftRef = useRef(draft);
  useEffect(() => {
    draftRef.current = draft;
  }, [draft]);

  // Server refresh (router.refresh after photo processing) replaces local state
  const [prevInitial, setPrevInitial] = useState(initial);
  if (initial !== prevInitial) {
    setPrevInitial(initial);
    if (initial) setDraft(initial);
  }

  const { pending: publishing, publish } = useDraftActions(draft);

  const doneImages = orderedDoneImages(draft.images).length;
  const unconfirmed = locked ? [] : unconfirmedFields(draft);
  // What holds publishing: empty required fields and unsure AI suggestions nobody confirmed.
  const blocking = [...draft.missing_fields, ...unconfirmed];
  const statuses = Object.fromEntries(WIZARD_STEPS.map((s) => [s.key, stepStatus(s.key, blocking, doneImages)])) as Record<
    StepKey,
    StepStatus
  >;
  const goTo = useCallback(
    (next: StepKey) => {
      if (next === step) return;
      // Leaving a step reveals what it lacked; arriving from Revisar reveals the target (the checklist just named it).
      setSeen((prev) => new Set([...prev, step, ...(step === "review" ? [next] : [])]));
      setStep(next);
      setUrlParams({ step: next });
      scrollRef.current?.scrollTo({ top: 0 });
    },
    [step],
  );

  useGSAP(
    () => {
      const mm = gsap.matchMedia();
      mm.add("(prefers-reduced-motion: no-preference)", () => {
        gsap.fromTo(contentRef.current, { opacity: 0, y: 12 }, { opacity: 1, y: 0, duration: 0.25, ease: "power2.out", clearProps: "transform,opacity" });
      });
      return () => mm.revert();
    },
    { dependencies: [step], scope: contentRef },
  );

  const tone = useCallback(
    (key: string): FieldTone => {
      if (draft.missing_fields.includes(key)) {
        const owner = stepOfField(key);
        return owner && seen.has(owner) ? "missing" : "ok";
      }
      const source = draft.field_source[key];
      // Photo analysis: per-field confidence under the autofill threshold needs a look.
      if (source === "ai") return (draft.field_confidence[key] ?? 1) < CONFIDENCE.autofill ? "uncertain" : "ok";
      // The owner decided (typed, dictated, or confirmed): nothing to flag.
      if (source === "user") return "ok";
      // Unmarked: dictated with doubt, flagged under the coarse voice confidence keys.
      return (draft.field_confidence[legacyConfidenceKey(key)] ?? 1) < LEGACY_UNCERTAIN_BELOW ? "uncertain" : "ok";
    },
    [draft.missing_fields, draft.field_source, draft.field_confidence, seen],
  );

  /** Creates the draft row the first time something real happens; later calls reuse it. */
  const creatingRef = useRef<Promise<string> | null>(null);
  const ensureDraft = useCallback(async (): Promise<string> => {
    if (draftRef.current.id) return draftRef.current.id;
    creatingRef.current ??= (async () => {
      const res = await createDraft("voice", { match_kind: "new_product" });
      if (!res.success) {
        creatingRef.current = null;
        throw new Error(res.error);
      }
      const { id, sku, draft: created } = res.data;
      draftRef.current = { ...draftRef.current, id, sku };
      // Identity only: keep what was typed locally; the pending save returns the merged row.
      setDraft((d) => ({ ...d, id, sku, created_at: created.created_at, updated_at: created.updated_at }));
      setUrlParams({ d: id });
      return id;
    })();
    return creatingRef.current;
  }, []);

  const save = useCallback(
    (patch: DraftUpdate) => {
      setDraft((d) => ({ ...d, ...patch }) as DraftWithImages);
      startSaving(async () => {
        try {
          const id = await ensureDraft();
          const res = await updateDraft(id, patch);
          if (res.success) setDraft((d) => ({ ...res.data, images: d.images }));
          else toast.error(res.error);
        } catch (e) {
          toast.error(e instanceof Error ? e.message : "No se pudo guardar");
        }
      });
    },
    [ensureDraft],
  );
  const set = useCallback(
    <K extends keyof DraftFields>(key: K, value: DraftFields[K]) => save({ [key]: value } as DraftUpdate),
    [save],
  );

  const onVoiceDraft = useCallback((next: DraftWithImages, nextWarnings: string[]) => {
    const prev = draftRef.current;
    const filled = (Object.keys(CHANGE_LABEL) as (keyof DraftFields)[])
      .filter((k) => JSON.stringify(prev[k]) !== JSON.stringify(next[k]))
      .map((k) => CHANGE_LABEL[k]);
    setDraft((d) => ({ ...next, images: d.images }));
    setWarnings(nextWarnings);
    if (filled.length) toast.success(`Listo: ${filled.join(", ")}`);
    else toast("No encontré datos nuevos en el dictado.");
    if (nextWarnings.length) toast(`${nextWarnings.length} aviso(s) para revisar en el último paso`, { icon: "⚠️" });
  }, []);

  const onPhotoDraft = useCallback((next: DraftWithImages, meta: PhotoAnalysisMeta) => {
    setDraft((d) => ({ ...next, images: d.images }));
    setWarnings(meta.warnings);
    const parts: string[] = [];
    if (meta.autofilled > 0) parts.push(`${meta.autofilled} autocompletados`);
    if (meta.suggested > 0) parts.push(`${meta.suggested} por revisar`);
    if (parts.length) toast.success(`Listo: ${parts.join(" · ")}`);
    else toast("No encontré datos nuevos en las fotos.");
    if (meta.warnings.length) toast(`${meta.warnings.length} aviso(s) para revisar en el último paso`, { icon: "⚠️" });
  }, []);

  const photoAnalysis = usePhotoAnalysis(draft.id, onPhotoDraft, ensureDraft);
  const refreshDraft = useCallback(() => router.refresh(), [router]);
  const onImageChange = useCallback((image: DraftImageRow) => {
    setDraft((current) => {
      if (current.id !== image.draft_id) return current;
      const images = current.images.filter((row) => row.id !== image.id).map((row) => {
        if (image.status !== "pending") return row;
        return {
          ...row,
          is_main: image.is_main ? false : row.is_main,
          shot_role: image.shot_role && isSingleSlot(image.shot_role) && row.shot_role === image.shot_role ? null : row.shot_role,
        };
      });
      return { ...current, images: [...images, image].sort((a, b) => a.position - b.position) };
    });
  }, []);
  const onImageRemoved = useCallback((id: string) => {
    setDraft((current) => ({ ...current, images: current.images.filter((image) => image.id !== id) }));
  }, []);
  // Both live here so a change of step never interrupts an upload or an edit.
  const queue = useCaptureQueue(locked ? "" : draft.id, ensureDraft, onImageChange, refreshDraft, onImageRemoved);
  const retouch = usePhotoRetouch(draft.id, refreshDraft);

  // Publishing waits for every photo: none may be dropped silently.
  const uploads = queue.jobs.filter((job) => job.status !== "done");
  const photoBlock = uploads.some((job) => job.status === "failed")
    ? "Hay fotos sin subir"
    : uploads.length > 0
      ? "Subiendo fotos…"
      : draft.images.some(isUnprocessed)
        ? "Esperando a la PC"
        : null;
  const importIncomplete = driveImportSource(draft.source_row)?.complete === false;
  const canPublish = !locked && !importIncomplete && blocking.length === 0 && doneImages >= MIN_DONE_IMAGES && !photoBlock;
  // The color arrives with the processed front photo, so while photos are pending it isn't the owner's to fill.
  const ownBlocking = photoBlock ? blocking.filter((key) => key !== "main_color_hex") : blocking;
  const blockedLabel = importIncomplete
    ? "Importación incompleta"
    : draft.missing_fields.length === 0 && unconfirmed.length > 0
      ? "Confirma lo sugerido para publicar"
      : ownBlocking.length === 0 && photoBlock
        ? photoBlock
        : "Completa los pasos para publicar";

  const originalsReady = hasRequiredOriginals(draft.images);
  const analyzing = photoAnalysis.state === "analyzing";
  const analysisReady = originalsReady && !analyzing;
  // Not `disabled`: a phone has no hover, so tapping it early says what is missing.
  const analysisButton = (
    <button
      type="button"
      aria-disabled={!analysisReady}
      aria-label={analyzing ? "Analizando fotos" : "Analizar con IA"}
      title={originalsReady ? "Analizar con IA" : ORIGINALS_HINT}
      onClick={() => {
        if (analysisReady) void photoAnalysis.analyze();
        else if (!analyzing) toast(ORIGINALS_HINT, { id: "originals-hint" });
      }}
      className={`pointer-events-auto flex h-14 w-14 flex-col items-center justify-center rounded-full border text-[11px] font-semibold leading-none shadow-lg transition-colors ${
        analysisReady ? "border-gray-900 bg-white text-gray-900" : "border-gray-200 bg-gray-100 text-gray-400"
      }`}
    >
      {analyzing ? <Loader2 className="h-5 w-5 animate-spin text-gray-900" aria-hidden /> : <Sparkles className="h-5 w-5" aria-hidden />}
      <span className="mt-0.5" aria-hidden>IA</span>
    </button>
  );

  const saved = isSaved(draft);
  const stepProps: StepProps = { draft, locked, tone, save, set, ensureDraft };
  const index = WIZARD_STEPS.findIndex((s) => s.key === step);
  const prevStep = WIZARD_STEPS[index - 1];
  const nextStep = WIZARD_STEPS[index + 1];

  return (
    <div className="fixed inset-0 z-40 flex min-h-0 min-w-0 flex-col bg-gray-50 md:static md:z-auto md:flex-1">
      <header className="border-b border-gray-200 bg-white">
        <div className="mx-auto flex w-full max-w-xl items-center gap-2 px-3 py-2">
          <Link href="/admin/staging" aria-label="Volver a Staging" className="grid h-10 w-10 shrink-0 place-items-center rounded-full text-gray-700 hover:bg-gray-100">
            <ArrowLeft className="h-5 w-5" />
          </Link>
          <div className="min-w-0 flex-1">
            <p className="text-xs text-gray-500">
              {saved ? draft.sku : "Nuevo producto"} ·{" "}
              <span aria-live="polite">{saving ? "Guardando…" : saved ? "Guardado" : "Aún sin guardar"}</span>
            </p>
            <p className="truncate text-sm font-medium text-gray-900">{draft.name ?? "Producto sin nombre"}</p>
          </div>
          {saved && <MoreMenu draft={draft} />}
        </div>
        <WizardStepper current={step} statuses={statuses} onSelect={goTo} />
      </header>

      <div className="relative min-h-0 flex-1">
        <div ref={scrollRef} className="h-full overflow-y-auto">
          <div ref={contentRef} className="mx-auto w-full max-w-xl px-5 pb-36 pt-8">
            {importIncomplete && !locked && (step === "photos" || step === "review") && (
              <p className="mb-5 rounded-xl bg-amber-50 p-3 text-sm text-amber-900">{IMPORT_INCOMPLETE}</p>
            )}
            {step === "photos" && (
              <PhotosStep draft={draft} locked={locked} queue={queue} retouch={retouch} ironEnabled={ironEnabled} onChange={refreshDraft} />
            )}
            {step === "product" && (
              <Suspense fallback={<StepSkeleton />}>
                <ProductStep {...stepProps} context={contextPromise} />
              </Suspense>
            )}
            {step === "variant" && <VariantStep {...stepProps} />}
            {step === "price" && <PriceStep {...stepProps} />}
            {step === "review" && (
              <ReviewStep
                draft={draft}
                warnings={warnings}
                goTo={goTo}
                confirm={(key) => set(key, draft[key])}
                retouch={retouch}
                ironEnabled={ironEnabled}
                onChange={refreshDraft}
              />
            )}
          </div>
        </div>
        {!locked && (
          <div className="pointer-events-none absolute bottom-4 right-4 z-30 flex flex-col items-end gap-2">
            {analyzing && <span className="sr-only" role="status">Analizando fotos</span>}
            {photoAnalysis.error && (
              <p className="max-w-[min(21rem,calc(100vw-2rem))] rounded-xl border border-rose-200 bg-white px-3 py-2 text-sm text-rose-800 shadow" role="alert">
                {photoAnalysis.error}
              </p>
            )}
            {step === "review"
              ? analysisButton
              : <VoiceFab draftId={draft.id} onDraft={onVoiceDraft} ensureDraft={ensureDraft} leadingAction={analysisButton} />}
          </div>
        )}
      </div>

      <footer className="border-t border-gray-200 bg-white pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3">
        <div className="mx-auto flex w-full max-w-xl items-center gap-3 px-5">
          {prevStep ? (
            <button
              type="button"
              onClick={() => goTo(prevStep.key)}
              className="flex h-12 items-center gap-2 rounded-xl border border-gray-200 bg-white px-4 text-sm font-medium text-gray-800"
            >
              <ArrowLeft className="h-4 w-4" /> Atrás
            </button>
          ) : (
            <span />
          )}
          {nextStep ? (
            <button
              type="button"
              onClick={() => goTo(nextStep.key)}
              className="flex h-12 flex-1 items-center justify-center gap-2 rounded-xl bg-gray-900 text-sm font-medium text-white"
            >
              Siguiente: {nextStep.label} <ArrowRight className="h-4 w-4" />
            </button>
          ) : draft.status === "published" ? (
            <button
              type="button"
              // full load on purpose: a clean wizard, no leftover state from this product
              // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- see above
              onClick={() => window.location.assign("/admin/capture/new")}
              className="flex h-12 flex-1 items-center justify-center rounded-xl bg-gray-900 text-sm font-medium text-white"
            >
              Capturar otro producto
            </button>
          ) : (
            <button
              type="button"
              onClick={publish}
              disabled={!canPublish || publishing}
              className="flex h-12 flex-1 items-center justify-center gap-2 rounded-xl bg-gray-900 px-3 text-sm font-medium text-white disabled:opacity-40"
            >
              {publishing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Rocket className="h-4 w-4" />}
              {publishing ? "Publicando…" : canPublish ? "Publicar" : blockedLabel}
            </button>
          )}
        </div>
      </footer>
    </div>
  );
}

export function StepSkeleton() {
  return (
    <div className="animate-pulse space-y-6" aria-hidden="true">
      <div className="h-6 w-40 rounded bg-gray-200" />
      <div className="h-12 rounded-xl bg-gray-200" />
      <div className="h-12 rounded-xl bg-gray-200" />
      <div className="h-12 rounded-xl bg-gray-200" />
    </div>
  );
}
