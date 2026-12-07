import type { ManifestPhoto, PhotoDescription } from "./manifest";

interface GarmentGroup {
  anchor: ManifestPhoto;
  photos: ManifestPhoto[];
  doubts: string[];
}

const normalized = (text: string) => text.toLowerCase().normalize("NFD").replace(/\p{Diacritic}/gu, "")
  .replace(/[^a-z0-9]+/g, " ").trim();
const common = (left: string[], right: string[]) => {
  const words = new Set(left.map(normalized).filter(Boolean));
  return right.some((term) => words.has(normalized(term)));
};
const same = (left: string | null, right: string | null) => !!left && !!right
  && !!normalized(left) && normalized(left) === normalized(right);
const conflict = (left: string | null, right: string | null) => !!left && !!right && !same(left, right);
const isGeneralType = (specific: string, general: string) => {
  const generalType = normalized(general);
  return !!generalType && normalized(specific).startsWith(`${generalType} `);
};

function captureTime(photo: ManifestPhoto) {
  if (photo.capturedLocal) return Date.parse(photo.capturedLocal + "Z");
  return photo.capturedAt ? Date.parse(photo.capturedAt) : NaN;
}

function compatible(anchor: PhotoDescription, candidate: PhotoDescription) {
  if (conflict(anchor.brand, candidate.brand)) return false;
  if (candidate.view === "back") {
    return !conflict(anchor.garmentType, candidate.garmentType) && !conflict(anchor.mainColor, candidate.mainColor);
  }
  return true;
}

function matchScore(anchorPhoto: ManifestPhoto, photo: ManifestPhoto, positions: Map<ManifestPhoto, number>) {
  const anchor = anchorPhoto.description!;
  const candidate = photo.description!;
  if (!compatible(anchor, candidate)) return 0;
  const text = common(anchor.visibleText, candidate.visibleText);
  const feature = common(anchor.features, candidate.features);
  const color = same(anchor.mainColor, candidate.mainColor);
  const brand = same(anchor.brand, candidate.brand);
  const distance = Math.abs(positions.get(anchorPhoto)! - positions.get(photo)!);
  const seconds = Math.abs(captureTime(anchorPhoto) - captureTime(photo)) / 1000;
  const near = distance <= 2 && (!Number.isFinite(seconds) || seconds <= 45);
  // Close-ups often omit garment attributes such as sleeve length. Use the broader
  // type only when brand, color, and capture order also support the match.
  const generalDetail = candidate.view === "detail" && brand && color
    && distance <= 2 && (!Number.isFinite(seconds) || seconds <= 120)
    && isGeneralType(anchor.garmentType, candidate.garmentType);
  const type = same(anchor.garmentType, candidate.garmentType) || generalDetail;
  const sharedEvidence = text || feature || (type && color && (candidate.view === "back" || brand));
  if (!sharedEvidence) return 0;
  return (text ? 6 : 0) + (feature ? 4 : 0) + (color ? 2 : 0) + (type ? 2 : 0) + (brand ? 2 : 0) + (near ? 2 : 0);
}

export function sortForReview(photos: readonly ManifestPhoto[]) {
  return [...photos].sort((a, b) => {
    const first = captureTime(a);
    const second = captureTime(b);
    if (Number.isFinite(first) && Number.isFinite(second) && first !== second) return first - second;
    if (Number.isFinite(first) !== Number.isFinite(second)) return Number.isFinite(first) ? -1 : 1;
    return a.originalName.localeCompare(b.originalName, undefined, { numeric: true });
  });
}

/** Local matching. Ambiguous candidates stay in the review pile with a reason. */
export function groupPhotos(input: readonly ManifestPhoto[]) {
  const photos = sortForReview(input.filter((photo) => photo.description));
  const positions = new Map(photos.map((photo, index) => [photo, index]));
  const groups: GarmentGroup[] = photos.filter((photo) => photo.description?.view === "front")
    .map((anchor) => ({ anchor, photos: [anchor], doubts: [] }));
  const unassigned = new Map<ManifestPhoto, string>();
  for (const photo of input) {
    if (!photo.description) unassigned.set(photo, photo.error ?? "Sin descripción.");
  }
  for (const photo of photos) {
    const view = photo.description!.view;
    if (view === "front") continue;
    if (view === "other") {
      unassigned.set(photo, "La vista no está identificada.");
      continue;
    }
    const candidates = groups.map((group) => ({ group, score: matchScore(group.anchor, photo, positions) }))
      .filter(({ score }) => score >= 6)
      .sort((a, b) => b.score - a.score);
    const [best, second] = candidates;
    if (!best) {
      unassigned.set(photo, "No hay un frente con rasgos coincidentes suficientes.");
      continue;
    }
    if (second && best.score - second.score < 3) {
      unassigned.set(photo, "Coincide con más de una prenda. Confirma si son gemelas.");
      for (const { group, score } of candidates) {
        if (best.score - score < 3) group.doubts.push(`Coincidencia ambigua con ${photo.originalName}.`);
      }
      continue;
    }
    if (view === "back" && best.group.photos.some((item) => item.description?.view === "back")) {
      unassigned.set(photo, "Ya se propuso otra espalda para esta prenda.");
      best.group.doubts.push(`Revisa qué espalda corresponde. También coincidió ${photo.originalName}.`);
      continue;
    }
    best.group.photos.push(photo);
  }
  for (const group of groups) {
    if (!group.photos.some((photo) => photo.description?.view === "detail")) {
      group.doubts.push("Falta una foto de detalle para el análisis.");
    }
  }
  return { groups, unassigned };
}
