import { link, lstat, mkdir, readFile, unlink } from "node:fs/promises";
import { join, posix } from "node:path";
import { z } from "zod";
import { groupPhotos } from "@/lib/ingest/groupPhotos";
import {
  GARMENT_FOLDER_PATTERN, GARMENTS_DIR, ManifestGarmentSchema, UNASSIGNED_DIR,
  garmentFolderName, type BatchManifest,
} from "@/lib/ingest/manifest";
import { sha256 } from "./photo";
import type { BatchLayout } from "./report";
import { relativePhotoName, saveManifest, writeJson } from "./workspace";

const JOURNAL = ".agrupacion.json";
const Plan = z.object({
  garments: z.array(ManifestGarmentSchema),
  moves: z.array(z.object({
    original: z.string().regex(/^sin-asignar\/[a-z\d-]+\.jpg$/),
    folder: z.string().regex(GARMENT_FOLDER_PATTERN),
    file: z.string().regex(/^(front|back|detail|label|defect|extra-\d+)\.jpg$/),
    hash: z.string().regex(/^[a-f\d]{64}$/),
  })),
});
type Plan = z.infer<typeof Plan>;
const fsErr = (error: unknown) => (error as NodeJS.ErrnoException).code;

function originalPath(photo: BatchManifest["photos"][number], index: number) {
  return relativePhotoName(index + 1, photo.sourcePath ?? photo.originalName, ".jpg");
}

function preparePlan(manifest: BatchManifest, layout: BatchLayout): Plan {
  const indexed = manifest.photos.map((photo, index) => ({ photo, original: originalPath(photo, index) }));
  const eligible = indexed.filter(({ photo, original }) => layout.locations.get(photo) === original);
  if (eligible.some(({ photo }) => photo.width !== null && !photo.describedWith)) {
    throw new Error("Todavía hay fotos sin describir. Agrupa cuando termine la clasificación.");
  }
  const { groups, unassigned } = groupPhotos(eligible.map(({ photo }) => photo));
  const paths = new Map(eligible.map(({ photo, original }) => [photo, original]));
  const occupied = new Set(layout.folderNames.map((name) => Number(name.split("-")[0])));
  const notes = manifest.garments.filter((group) => layout.folderNames.includes(group.folder));
  const moves = [];
  let index = 1;
  for (const [photo, reason] of unassigned) photo.unassignedReason = reason;
  for (const group of groups) {
    while (occupied.has(index)) index++;
    const description = group.anchor.description!;
    const folder = garmentFolderName(index++, [description.garmentType, description.brand, description.mainColor]
      .filter(Boolean).join(" "));
    notes.push({ folder, doubts: group.doubts });
    const roles = new Set<string>();
    let extra = 1;
    for (const photo of group.photos) {
      const role = photo.description!.view;
      const file = roles.has(role) ? `extra-${extra++}.jpg` : `${role}.jpg`;
      roles.add(role);
      moves.push({ original: paths.get(photo)!, folder, file, hash: photo.sha256 });
    }
  }
  return Plan.parse({ moves, garments: notes });
}

async function readPlan(root: string) {
  try {
    return Plan.parse(JSON.parse(await readFile(join(root, JOURNAL), "utf8")));
  } catch (error) {
    if (fsErr(error) === "ENOENT") return null;
    throw error;
  }
}

async function moveExclusive(root: string, move: Plan["moves"][number]) {
  const from = join(root, move.original);
  const destination = posix.join(GARMENTS_DIR, move.folder, move.file);
  const to = join(root, destination);
  const parent = join(root, GARMENTS_DIR, move.folder);
  let source;
  try {
    source = await lstat(from);
  } catch (error) {
    if (fsErr(error) === "ENOENT") return;
    throw error;
  }
  if (!source.isFile() || source.isSymbolicLink() || sha256(await readFile(from)) !== move.hash) return;
  await mkdir(parent, { recursive: true });
  const folder = await lstat(parent);
  if (!folder.isDirectory() || folder.isSymbolicLink()) throw new Error(`Carpeta de prenda inválida: ${move.folder}`);
  try {
    await link(from, to);
  } catch (error) {
    if (fsErr(error) !== "EEXIST") throw error;
    // Resume an interrupted move only if the destination was linked to the exact same inode.
    const other = await lstat(to);
    if (!other.isFile() || other.ino === 0 || other.ino !== source.ino || other.dev !== source.dev) return;
  }
  await unlink(from);
}

export async function arrangeBatch(root: string, manifest: BatchManifest, layout: BatchLayout) {
  if (manifest.groupedAt) return;
  let plan = await readPlan(root);
  if (!plan) {
    plan = preparePlan(manifest, layout);
    await saveManifest(root, manifest);
    await writeJson(join(root, JOURNAL), plan);
  }
  for (const move of plan.moves) await moveExclusive(root, move);
  manifest.garments = plan.garments;
  manifest.groupedAt = new Date().toISOString();
  await saveManifest(root, manifest);
  await unlink(join(root, JOURNAL));
}

export function updatePaths(manifest: BatchManifest, layout: BatchLayout) {
  for (const photo of manifest.photos) {
    const current = layout.locations.get(photo);
    if (!current) continue;
    photo.path = current;
    if (!current.startsWith(`${UNASSIGNED_DIR}/`)) delete photo.unassignedReason;
  }
}
