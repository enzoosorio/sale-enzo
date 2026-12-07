import { lstat, readFile } from "node:fs/promises";
import { extname, join, posix } from "node:path";
import { hasRequiredOriginals, isSingleSlot, roleRank } from "@/lib/capture/photoSlots";
import { photoTreatment } from "@/lib/capture/photoState";
import { provisionalName } from "@/lib/catalog/provisionalName";
import type { ShotRole } from "@/lib/catalog/schema";
import { GARMENTS_DIR, shotRoleFromFileName, type ManifestPhoto } from "@/lib/ingest/manifest";
import type { ORIGINAL_IMAGE_EXTENSIONS } from "@/lib/storage/keys";
import { sha256 } from "./photo";
import { loadManifest, readBatchLayout } from "./workspace";

const MAX_PHOTO_BYTES = 64 * 1024 * 1024;
type OriginalType = keyof typeof ORIGINAL_IMAGE_EXTENSIONS;
const CONTENT_TYPE: Record<string, OriginalType> = {
  ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp",
  ".gif": "image/gif", ".avif": "image/avif", ".heic": "image/heic", ".heif": "image/heif",
};

type ImportPhoto = {
  path: string;
  hash: string;
  role: ShotRole | null;
  treatment: ReturnType<typeof photoTreatment>;
  contentType: OriginalType | null;
  position: number;
  issue: string | null;
};

export interface ImportGarment {
  folder: string;
  fingerprint: string;
  status: "pending_review";
  suggestedName: string;
  photos: ImportPhoto[];
  canAnalyze: boolean;
  issues: string[];
}

/** Never trust a saved manifest path or a symlink as a source for upload. */
export async function readImportPhoto(root: string, path: string) {
  const parent = await lstat(join(root, posix.dirname(path)));
  const file = await lstat(join(root, path));
  if (!parent.isDirectory() || parent.isSymbolicLink() || !file.isFile() || file.isSymbolicLink()) {
    throw new Error(`La foto no es un archivo normal: ${path}`);
  }
  if (!file.size || file.size > MAX_PHOTO_BYTES) throw new Error(`Tamaño de foto inválido: ${path}`);
  return readFile(join(root, path));
}

export async function planImport(root: string, selected: readonly string[] = []) {
  const manifest = await loadManifest(root);
  if (!manifest) throw new Error("El lote no tiene manifest.json. Prepara el lote primero.");
  const layout = await readBatchLayout(root, manifest);
  const byPath = new Map<string, ManifestPhoto>();
  for (const [photo, path] of layout.locations) byPath.set(path, photo);
  const allPaths = [...byPath.keys(), ...layout.untracked];

  for (const folder of selected) {
    if (!layout.folderNames.includes(folder)) throw new Error(`No se encontró la carpeta de prenda ${folder}.`);
  }
  const garments: ImportGarment[] = [];
  for (const folder of layout.folderNames) {
    if (selected.length && !selected.includes(folder)) continue;
    const paths = allPaths.filter((path) => posix.dirname(path) === posix.join(GARMENTS_DIR, folder))
      .sort((a, b) => roleRank(shotRoleFromFileName(posix.basename(a))) - roleRank(shotRoleFromFileName(posix.basename(b)))
        || a.localeCompare(b, "en"));
    if (!paths.length) {
      if (selected.includes(folder)) throw new Error(`La carpeta ${folder} no tiene fotografías.`);
      continue;
    }
    const issues: string[] = [];
    const roles = new Set<ShotRole>();
    const photos: ImportPhoto[] = [];
    for (const [index, path] of paths.entries()) {
      const photo = byPath.get(path);
      let role = shotRoleFromFileName(posix.basename(path));
      if (role && isSingleSlot(role) && roles.has(role)) {
        issues.push(`Casilla repetida (${role}). ${posix.basename(path)} queda sin asignar.`);
        role = null;
      }
      if (role) roles.add(role);
      const issue = photo?.width === null ? photo.error ?? "La foto no se pudo abrir."
        : !CONTENT_TYPE[extname(path).toLowerCase()] ? "Formato no compatible. Convierte la foto a JPEG." : null;
      photos.push({
        path, hash: photo?.sha256 ?? sha256(await readImportPhoto(root, path)), role,
        treatment: photoTreatment(role), contentType: CONTENT_TYPE[extname(path).toLowerCase()] ?? null,
        position: index + 1, issue,
      });
    }
    const canAnalyze = hasRequiredOriginals(photos.map((photo) => ({
      shot_role: photo.role, original_key: photo.issue ? null : photo.hash,
    })));
    for (const [role, label] of [["front", "frente"], ["detail", "detalle"]] as const) {
      if (!photos.some((photo) => photo.role === role && !photo.issue)) issues.push(`Falta una foto de ${label} para analizar.`);
    }
    const front = photos.find((photo) => photo.role === "front");
    const description = front ? byPath.get(front.path)?.description : null;
    garments.push({
      folder,
      fingerprint: sha256(Buffer.from(photos.map((photo) => photo.hash).sort().join("\n"))),
      status: "pending_review",
      suggestedName: provisionalName({
        subcategoryName: null, brand: description?.brand, colorHex: null,
        photo: description ?? {},
      }) ?? "Prenda",
      photos, canAnalyze, issues,
    });
  }
  return {
    batch: manifest.batch,
    garments,
    unassigned: allPaths.filter((path) => posix.dirname(path) === "sin-asignar").length,
  };
}
