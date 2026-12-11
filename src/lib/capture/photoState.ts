import type { ShotRole } from "@/lib/catalog/schema";
import type { DraftImageRow } from "@/types/staging";

/**
 * Contract between whoever uploads photos (wizard, batch import) and whoever
 * processes them (the local processor on the owner's PC). Documented in
 * docs/CAPTURE_CONTRACTS.md; keep both in step.
 *
 * Uploaders only store the original and leave the row `pending`. The phone never
 * removes backgrounds. Pure module: safe for the browser, the server and scripts.
 */

/** `cutout`: background removed and cropped. `web-only`: full frame, only optimized for the web. */
export type PhotoTreatment = "cutout" | "web-only";

/**
 * Close-ups where the framing is the point: a logo, a label or a defect is never
 * cropped or ironed. The processor still removes a visible green backdrop (keeping
 * the frame) and ships the plain frame when there is none; `bg_provider` tells which.
 */
const WEB_ONLY_ROLES: readonly ShotRole[] = ["detail", "label", "defect"];

/** Unassigned photos are treated as garment shots. */
export const photoTreatment = (role: ShotRole | null): PhotoTreatment =>
  role && WEB_ONLY_ROLES.includes(role) ? "web-only" : "cutout";

/** A `processing` photo untouched this long belongs to a processor that died: it can be taken over. */
export const STALE_PROCESSING_MS = 10 * 60_000;

/** The original is stored but there is no finished rendition yet: publishing waits for these. */
export const isUnprocessed = (image: Pick<DraftImageRow, "original_key" | "status">): boolean =>
  !!image.original_key && image.status !== "done";

/** What to call the state of an unprocessed photo, in words for the owner. */
export function unprocessedLabel(image: Pick<DraftImageRow, "status" | "shot_role">): string {
  if (image.status === "processing") return "Procesando en la PC";
  if (image.status === "failed") return "Falló en la PC";
  return photoTreatment(image.shot_role) === "cutout" ? "Recorte pendiente" : "Optimización pendiente";
}

/**
 * Columns that send a stored photo back to the processor. Rendition keys stay on
 * the row (the processor replaces them and deletes the old objects). An ironed
 * rendition belongs to the previous cutout, so it stops counting; its version
 * number stays because generations were paid for.
 */
export const REPROCESS_PATCH = {
  status: "pending",
  error: null,
  needs_review: false,
  cutout_quality: null,
  bg_provider: null,
  ironed_status: "none",
  ironed_check: null,
} as const;

/**
 * Moving a photo to a slot with the other treatment invalidates what was made for
 * it. A cutout records its `bg_provider`; a web-only rendition leaves it null.
 * Unassigning (`null`) never reprocesses: a displaced close-up must not get cut.
 */
export function needsReprocessing(
  image: Pick<DraftImageRow, "original_key" | "status" | "bg_provider" | "shot_role">,
  nextRole: ShotRole | null,
): boolean {
  if (!image.original_key || nextRole === null) return false;
  const next = photoTreatment(nextRole);
  // In flight: the processor picked a treatment from the old role.
  if (image.status === "processing") return photoTreatment(image.shot_role) !== next;
  if (image.status !== "done") return false;
  // A close-up may carry a cutout (backdrop visible) or not; either way it was made for close-up
  // framing, so only the role class matters. A garment shot is always a tight cutout.
  return photoTreatment(image.shot_role) !== next;
}
