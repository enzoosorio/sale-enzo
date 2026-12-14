import { z } from "zod";
import type { ShotRole } from "../catalog/schema";

/**
 * Contract of a photo batch on the owner's PC (docs/CAPTURE_CONTRACTS.md):
 *
 *   ingest/<batch>/prendas/NNN-slug/{front,back,detail}.jpg
 *   ingest/<batch>/sin-asignar/
 *   ingest/<batch>/manifest.json
 *   ingest/<batch>/contactos.html
 *
 * FOLDERS ARE THE SOURCE OF TRUTH: which photos form a garment, and each one's
 * slot, is whatever sits in the folders now, after the owner moved files around.
 * The manifest only remembers what can't be read back from them. Photos are
 * matched to it by content hash, never by path.
 *
 * Pure module with relative imports, so scripts can use it too.
 */

export const MANIFEST_VERSION = 1;
export const INGEST_ROOT = "ingest";
/** Where the downloaded Drive ZIP or folder is dropped, inside INGEST_ROOT. */
export const INBOX_DIR = "inbox";
export const GARMENTS_DIR = "prendas";
export const UNASSIGNED_DIR = "sin-asignar";
export const MANIFEST_FILE = "manifest.json";
export const CONTACT_SHEET_FILE = "contactos.html";

const SLUG = "[a-z0-9]+(?:-[a-z0-9]+)*";
/** A batch folder: lowercase words, digits and hyphens, e.g. `2026-12-04-drive`. */
export const BATCH_NAME_PATTERN = new RegExp(`^${SLUG}$`);
/** A garment folder: three digits and a slug, e.g. `007-polo-negro`. */
export const GARMENT_FOLDER_PATTERN = new RegExp(`^\\d{3}-${SLUG}$`);

export function garmentFolderName(index: number, label: string): string {
  if (!Number.isInteger(index) || index < 1 || index > 999) throw new Error("A batch numbers its garments from 1 to 999");
  const slug = label
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `${String(index).padStart(3, "0")}-${slug || "prenda"}`;
}

const ROLE_FILE = /^(?:(front|back|detail|label|defect)|(extra)(?:-\d+)?)\.jpe?g$/i;

/**
 * Slot of a photo inside a garment folder, read from its file name. Any other
 * name stays with the garment as an unassigned photo: nothing is dropped.
 */
export function shotRoleFromFileName(fileName: string): ShotRole | null {
  const match = ROLE_FILE.exec(fileName);
  return match ? ((match[1] ?? match[2]).toLowerCase() as ShotRole) : null;
}

const IsoDateTime = z.iso.datetime({ offset: true });

/** What the vision model saw in one photo; the grouping is built from this. */
export const PhotoDescriptionSchema = z.object({
  view: z.enum(["front", "back", "detail", "label", "defect", "other"]),
  garmentType: z.string(),
  mainColor: z.string(),
  brand: z.string().nullable(),
  /** Logos and lettering as read: the strongest clue to match a close-up with its garment */
  visibleText: z.array(z.string()),
  features: z.array(z.string()),
});

export const ManifestPhotoSchema = z.object({
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  originalName: z.string().min(1),
  /** From EXIF; null when the file carries no date */
  capturedAt: IsoDateTime.nullable(),
  width: z.number().int().positive().nullable(),
  height: z.number().int().positive().nullable(),
  bytes: z.number().int().nonnegative(),
  /** Where it was last placed, relative to the batch folder. Informative: folders win. */
  path: z.string().min(1),
  /** Cached so a re-run never pays to describe the same photo twice */
  description: PhotoDescriptionSchema.nullable(),
  describedWith: z.object({ model: z.string(), at: IsoDateTime }).nullable(),
  /** Why the photo couldn't be read or described */
  error: z.string().nullable(),
  sourcePath: z.string().optional(),
  sourceSha256: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  sourceBytes: z.number().int().nonnegative().optional(),
  sourceModifiedAt: IsoDateTime.nullable().optional(),
  capturedLocal: z.string().nullable().optional(),
  orientation: z.number().int().min(1).max(8).nullable().optional(),
  unassignedReason: z.string().optional(),
});

export const ManifestGarmentSchema = z.object({
  folder: z.string().regex(GARMENT_FOLDER_PATTERN),
  /** What the owner should check on the contact sheet */
  doubts: z.array(z.string()),
  note: z.string().optional(),
});

export const BatchManifestSchema = z.object({
  version: z.literal(MANIFEST_VERSION),
  batch: z.string().regex(BATCH_NAME_PATTERN),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  source: z.object({ kind: z.enum(["folder", "zip", "drive"]), ref: z.string() }),
  photos: z.array(ManifestPhotoSchema),
  garments: z.array(ManifestGarmentSchema),
  ignoredEntries: z.array(z.string()).optional(),
  groupedAt: IsoDateTime.optional(),
});

export type PhotoDescription = z.infer<typeof PhotoDescriptionSchema>;
export type ManifestPhoto = z.infer<typeof ManifestPhotoSchema>;
export type ManifestGarment = z.infer<typeof ManifestGarmentSchema>;
export type BatchManifest = z.infer<typeof BatchManifestSchema>;
