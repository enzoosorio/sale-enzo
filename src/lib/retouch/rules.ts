import { photoTreatment } from "@/lib/capture/photoState";
import type { DraftImageRow } from "@/types/staging";

/** Paid generations allowed per photo between owner resets: the first, plus two retries. */
export const MAX_IRON_GENERATIONS = 3;
/** A "pending" ironing older than this is a crashed attempt, not a running one. */
export const STALE_PENDING_MS = 5 * 60_000;

type IronCandidate = Pick<
  DraftImageRow,
  "shot_role" | "status" | "original_key" | "cutout_quality" | "ironed_status" | "ironed_version" | "iron_attempts_base" | "updated_at"
>;

/**
 * Generations that count toward the cap. ironed_version only grows (it names the R2 keys and stamps
 * the cache URLs); the owner's reset moves iron_attempts_base up to it instead.
 */
export const ironAttemptsUsed = (image: Pick<DraftImageRow, "ironed_version" | "iron_attempts_base">) =>
  Math.max(0, image.ironed_version - image.iron_attempts_base);

export const ironAttemptsLeft = (image: Pick<DraftImageRow, "ironed_version" | "iron_attempts_base">) =>
  Math.max(0, MAX_IRON_GENERATIONS - ironAttemptsUsed(image));

/**
 * Why a photo can't be ironed right now, in words for the owner; null when it can.
 * Shared by the retouch route (the authority) and the comparator UI (the button state).
 */
export function ironBlockReason(image: IronCandidate, now = Date.now()): string | null {
  // Wear and damage are what a buyer of second-hand clothes needs to see.
  if (image.shot_role === "defect") return "Las fotos de defectos no se planchan: deben mostrar el desgaste real.";
  // Logos and text must never change, and these close-ups are exactly that.
  if (photoTreatment(image.shot_role) === "web-only") return "Las fotos de detalle y etiqueta no se planchan: se publican tal cual.";
  if (image.status !== "done" || !image.original_key) return "La foto aún no terminó de procesarse.";
  if (image.ironed_status === "accepted") return "Vuelve al recorte antes de generar otra versión.";
  if (image.cutout_quality?.verdict === "failed") return "Rehaz el recorte antes de planchar.";
  if (image.ironed_status === "pending" && now - Date.parse(image.updated_at) < STALE_PENDING_MS) {
    return "Ya se está planchando esta foto.";
  }
  if (ironAttemptsUsed(image) >= MAX_IRON_GENERATIONS) {
    return `Ya usaste las ${MAX_IRON_GENERATIONS} generaciones de esta foto.`;
  }
  return null;
}
