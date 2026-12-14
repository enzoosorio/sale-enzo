import { randomUUID } from "node:crypto";
import { lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, unlink, writeFile } from "node:fs/promises";
import { dirname, extname, join, posix, resolve } from "node:path";
import sharp from "sharp";
import {
  BatchManifestSchema, GARMENT_FOLDER_PATTERN, GARMENTS_DIR, MANIFEST_FILE, MANIFEST_VERSION,
  UNASSIGNED_DIR, type BatchManifest, type ManifestPhoto,
} from "@/lib/ingest/manifest";
import { captureMetadata, jpegPhoto, sha256 } from "./photo";
import { IMAGE_NAME, type BatchSource } from "./source";

export const THUMB_DIR = ".vistas";

export function relativePhotoName(index: number, source: string, extension: string) {
  const label = posix.basename(source, posix.extname(source)).normalize("NFD").replace(/\p{Diacritic}/gu, "")
    .toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 70) || "foto";
  return posix.join(UNASSIGNED_DIR, `${String(index).padStart(4, "0")}-${label}${extension}`);
}

export async function writeJson(path: string, data: unknown) {
  const temp = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temp, JSON.stringify(data, null, 2) + "\n", { flag: "wx" });
    await rename(temp, path);
  } finally {
    await unlink(temp).catch(() => undefined);
  }
}

export async function saveManifest(root: string, manifest: BatchManifest) {
  manifest.updatedAt = new Date().toISOString();
  await writeJson(join(root, MANIFEST_FILE), BatchManifestSchema.parse(manifest));
}

export async function loadManifest(root: string) {
  try {
    return BatchManifestSchema.parse(JSON.parse(await readFile(join(root, MANIFEST_FILE), "utf8")));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export async function ensureThumbnail(root: string, hash: string, source: Buffer) {
  const path = join(root, THUMB_DIR, `${hash}.webp`);
  try {
    const preview = await sharp(source).rotate().resize(320, 320, { fit: "inside", withoutEnlargement: true })
      .webp({ quality: 76 }).toBuffer();
    await writeFile(path, preview, { flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
}

const errorMessage = (error: unknown) => error instanceof Error ? error.message : String(error);

export async function inventoryBatch(base: string, batch: string, path: string, source: BatchSource) {
  const root = join(base, batch);
  const temp = await mkdtemp(join(base, `.${batch}-`));
  try {
    await Promise.all([UNASSIGNED_DIR, GARMENTS_DIR, THUMB_DIR].map((name) => mkdir(join(temp, name))));
    const now = new Date().toISOString();
    const manifest: BatchManifest = {
      version: MANIFEST_VERSION, batch, createdAt: now, updatedAt: now, source: { kind: source.kind, ref: path },
      photos: [], garments: [], ignoredEntries: [],
    };
    for await (const entry of source.entries()) {
      if (!IMAGE_NAME.test(entry.path) || posix.basename(entry.path).startsWith("._") || entry.path.split("/").includes("__MACOSX")) {
        manifest.ignoredEntries?.push(entry.path);
        continue;
      }
      // A read error leaves the ZIP untouched and prevents an incomplete inventory from being presented as complete.
      const original = await entry.read();
      const sourceHash = sha256(original);
      const metadata = await captureMetadata(original);
      let bytes = original;
      let width: number | null = null;
      let height: number | null = null;
      let extension = extname(entry.path).toLowerCase();
      let error: string | null = null;
      try {
        const converted = await jpegPhoto(original, entry.path);
        bytes = converted.data;
        ({ width, height } = converted.info);
        extension = ".jpg";
      } catch (cause) {
        error = `No se pudo convertir la foto. ${errorMessage(cause)}`;
      }
      const hash = sha256(bytes);
      const name = relativePhotoName(manifest.photos.length + 1, entry.path, extension);
      await writeFile(join(temp, name), bytes, { flag: "wx" });
      if (!error) await ensureThumbnail(temp, hash, bytes);
      manifest.photos.push({
        ...metadata, sha256: hash, originalName: posix.basename(entry.path), width, height,
        bytes: bytes.byteLength, path: name, description: null, describedWith: null, error,
        sourcePath: entry.path, sourceSha256: sourceHash, sourceBytes: original.byteLength,
        sourceModifiedAt: Number.isFinite(entry.modifiedAt.valueOf()) ? entry.modifiedAt.toISOString() : null,
      });
      if (manifest.photos.length % 10 === 0) console.log(`${manifest.photos.length} fotos inventariadas.`);
    }
    if (!manifest.photos.length) throw new Error("La fuente no contiene fotos compatibles.");
    await saveManifest(temp, manifest);
    await rename(temp, root);
    return manifest;
  } finally {
    if (dirname(resolve(temp)) === resolve(base)) await rm(temp, { recursive: true, force: true });
  }
}

export async function readBatchLayout(root: string, manifest: BatchManifest) {
  const garmentsPath = join(root, GARMENTS_DIR);
  for (const path of [root, garmentsPath]) {
    const info = await lstat(path);
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error("La carpeta del lote no es válida.");
  }
  const garmentRoot = await readdir(garmentsPath, { withFileTypes: true });
  const folderNames = garmentRoot.filter((entry) => entry.isDirectory() && GARMENT_FOLDER_PATTERN.test(entry.name))
    .map((entry) => entry.name).sort();
  const pathsByHash = new Map<string, string[]>();
  for (const relative of [UNASSIGNED_DIR, ...folderNames.map((name) => posix.join(GARMENTS_DIR, name))]) {
    const path = join(root, relative);
    const info = await lstat(path);
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error(`Carpeta de lote no válida: ${relative}`);
    for (const file of await readdir(path, { withFileTypes: true })) {
      if (!file.isFile() || !IMAGE_NAME.test(file.name)) continue;
      const name = posix.join(relative, file.name);
      const hash = sha256(await readFile(join(root, name)));
      const paths = pathsByHash.get(hash) ?? [];
      paths.push(name);
      pathsByHash.set(hash, paths);
    }
  }
  const previous = manifest.photos.map((photo) => photo.path);
  const locations = new Map<ManifestPhoto, string>();
  const used = new Set<string>();
  const assign = (photo: ManifestPhoto, path: string) => { locations.set(photo, path); used.add(path); };
  // Preserve known locations before matching moved files with identical bytes.
  for (const [index, photo] of manifest.photos.entries()) {
    if (!used.has(previous[index]) && pathsByHash.get(photo.sha256)?.includes(previous[index])) {
      assign(photo, previous[index]);
    }
  }
  for (const photo of manifest.photos) {
    if (locations.has(photo)) continue;
    const moved = pathsByHash.get(photo.sha256)?.find((path) => !used.has(path));
    if (moved) assign(photo, moved);
  }
  const untracked = [...pathsByHash.values()].flat().filter((path) => !used.has(path));
  return { locations, folderNames, untracked };
}
