import { SHOT_ROLES, type ShotRole } from "@/lib/catalog/schema";

export interface PhotoSlot {
  role: ShotRole;
  label: string;
  hint: string;
  /** `required`: always needed. `either`: one of these is needed besides the required ones. */
  need: "required" | "either" | "optional";
}

/**
 * Photo slots shown in the capture wizard. The minimum is the front plus either
 * the back or a detail (MIN_DONE_IMAGES photos); the rest help the buyer.
 */
export const PHOTO_SLOTS: readonly PhotoSlot[] = [
  { role: "front", label: "Frente", hint: "Prenda completa, de frente. Define el color.", need: "required" },
  { role: "back", label: "Espalda", hint: "Prenda completa, por detrás.", need: "either" },
  { role: "label", label: "Etiqueta", hint: "Talla y composición.", need: "optional" },
  { role: "detail", label: "Detalle", hint: "Logo, estampado o tela.", need: "either" },
  { role: "defect", label: "Defecto", hint: "Cualquier marca o desgaste.", need: "optional" },
  { role: "extra", label: "Otra", hint: "Lo que quieras mostrar.", need: "optional" },
];

export const EXTRA_SLOT = PHOTO_SLOTS[PHOTO_SLOTS.length - 1];
/** Slots that count towards the minimum: front, back and detail. */
export const MAIN_SLOTS = PHOTO_SLOTS.filter((s) => s.need !== "optional");
export const OPTIONAL_SLOTS = PHOTO_SLOTS.filter((s) => s.need === "optional");

/** What the owner still has to upload before the analysis can run; shared by the button and the server. */
export const ORIGINALS_HINT = "Sube la foto de frente y la de espalda o detalle para analizar";

/** Vision uses uploaded originals, even while their renditions are pending: front plus back or detail. */
export function hasRequiredOriginals(images: readonly { shot_role: ShotRole | null; original_key: string | null }[]): boolean {
  const uploaded = new Set(images.filter((image) => !!image.original_key).map((image) => image.shot_role));
  return uploaded.has("front") && (uploaded.has("back") || uploaded.has("detail"));
}

export const slotLabel = (role: ShotRole): string => PHOTO_SLOTS.find((s) => s.role === role)?.label ?? role;

/** Display rank of a role; unassigned photos go last. */
export function roleRank(role: ShotRole | null): number {
  return role === null ? SHOT_ROLES.length : SHOT_ROLES.indexOf(role);
}

/** Roles that hold a single photo. `extra` can hold many. */
export const isSingleSlot = (role: ShotRole): boolean => role !== "extra";
