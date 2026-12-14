import type { ManifestPhoto, PhotoDescription } from "./manifest";

interface GarmentGroup {
  anchor: ManifestPhoto;
  photos: ManifestPhoto[];
  doubts: string[];
}

/** Longest pause between two shots of the same garment. */
const MAX_SHOT_GAP_SECONDS = 120;
/** A second "front" taken this soon may be another view of the same garment. */
const MAX_RETAKE_GAP_SECONDS = 45;
const MAX_TIED_NOTES = 3;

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

const KINDS = [
  /^(camis|polo|sudadera|chaqueta|chompa|casaca|jersey|sueter|abrigo|chaleco|blusa|top)/,
  /^(pantal|short|bermuda|falda|jean)/,
  /^(calcet|media)/,
];
const kind = (type: string) => KINDS.findIndex((pattern) => pattern.test(normalized(type)));
const differentKind = (left: string, right: string) => {
  const [a, b] = [kind(left), kind(right)];
  return a >= 0 && b >= 0 && a !== b;
};

// Close-ups shift hues under the flash (gray reads as blue, red as orange), so only a
// warm against a cool color counts as a contradiction.
const WARM = /^(rojo|granate|burdeos|vino|naranja|terracota|coral|rosa)/;
const COOL = /^(azul|verde|turquesa|celeste|gris|negro|blanco)/;
const clashingColors = (left: string, right: string) => {
  const [a, b] = [normalized(left), normalized(right)];
  return (WARM.test(a) && COOL.test(b)) || (COOL.test(a) && WARM.test(b));
};
const similarColors = (left: string, right: string) => same(left, right)
  || [WARM, COOL].some((family) => family.test(normalized(left)) && family.test(normalized(right)));

function captureTime(photo: ManifestPhoto) {
  if (photo.capturedLocal) return Date.parse(photo.capturedLocal + "Z");
  return photo.capturedAt ? Date.parse(photo.capturedAt) : NaN;
}

/** False when either photo has no date: file order alone does not prove a sequence. */
const takenWithin = (earlier: ManifestPhoto, later: ManifestPhoto, seconds: number) =>
  (captureTime(later) - captureTime(earlier)) / 1000 <= seconds;

function contradicts(anchor: PhotoDescription, candidate: PhotoDescription) {
  return conflict(anchor.brand, candidate.brand)
    || differentKind(anchor.garmentType, candidate.garmentType)
    || clashingColors(anchor.mainColor, candidate.mainColor);
}

/**
 * The vision model sometimes calls a plain back or a collar close-up a "front". It is
 * one when it follows a branded front of the same color and either shows no brand or
 * lettering at all, or shows the manufacturing label.
 */
function isAnotherTake(anchor: PhotoDescription, next: PhotoDescription) {
  if (!anchor.brand || contradicts(anchor, next)) return false;
  const color = same(anchor.mainColor, next.mainColor)
    || [anchor.mainColor, next.mainColor].some((value) => normalized(value) === "multicolor");
  const plain = !next.brand && next.visibleText.length === 0;
  const label = next.visibleText.some((text) => /\b(made in|fabrique)\b/.test(normalized(text)));
  return color && (plain || label);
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
    && distance <= 2 && (!Number.isFinite(seconds) || seconds <= MAX_SHOT_GAP_SECONDS)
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

/**
 * Local matching. Each garment is shot in a burst that starts with its front, so a
 * photo joins the front before it unless its description contradicts that front.
 * Photos that break the sequence are matched by shared evidence; ambiguous ones stay
 * in the review pile with a reason.
 */
export function groupPhotos(input: readonly ManifestPhoto[]) {
  const photos = sortForReview(input.filter((photo) => photo.description));
  const positions = new Map(photos.map((photo, index) => [photo, index]));
  const groups: GarmentGroup[] = [];
  const unassigned = new Map<ManifestPhoto, string>();
  const outOfSequence: ManifestPhoto[] = [];
  for (const photo of input) {
    if (!photo.description) unassigned.set(photo, photo.error ?? "Sin descripción.");
  }

  const add = (group: GarmentGroup, photo: ManifestPhoto) => {
    if (photo.description!.view === "back" && group.photos.some((item) => item.description?.view === "back")) {
      unassigned.set(photo, "Ya se propuso otra espalda para esta prenda.");
      group.doubts.push(`Revisa qué espalda corresponde. También coincidió ${photo.originalName}.`);
      return;
    }
    group.photos.push(photo);
  };

  let burst: { group: GarmentGroup; last: ManifestPhoto } | null = null;
  for (const photo of photos) {
    const description = photo.description!;
    if (description.view === "front") {
      const previous = burst?.last.description?.view === "front"
        && takenWithin(burst.last, photo, MAX_RETAKE_GAP_SECONDS) ? burst : null;
      if (previous && isAnotherTake(previous.group.anchor.description!, description)) {
        previous.group.photos.push(photo);
        previous.group.doubts.push(
          `${photo.originalName} se describió como frente, pero parece otra toma de esta prenda. Revisa su rol.`,
        );
        previous.last = photo;
        continue;
      }
      const group: GarmentGroup = { anchor: photo, photos: [photo], doubts: [] };
      groups.push(group);
      if (previous && !contradicts(previous.group.anchor.description!, description)
        && similarColors(previous.group.anchor.description!.mainColor, description.mainColor)) {
        previous.group.doubts.push(`Puede ser la misma prenda que ${photo.originalName}.`);
        group.doubts.push(`Puede ser la misma prenda que ${previous.group.anchor.originalName}.`);
      }
      burst = { group, last: photo };
      continue;
    }
    if (description.view === "other") {
      unassigned.set(photo, "La vista no está identificada.");
      continue;
    }
    if (burst && takenWithin(burst.last, photo, MAX_SHOT_GAP_SECONDS)
      && !contradicts(burst.group.anchor.description!, description)) {
      add(burst.group, photo);
      burst.last = photo;
      continue;
    }
    // A long pause or a contradiction may mean a front is missing: stop trusting the order.
    outOfSequence.push(photo);
    burst = null;
  }

  for (const photo of outOfSequence) {
    const candidates = groups.map((group) => ({ group, score: matchScore(group.anchor, photo, positions) }))
      .filter(({ score }) => score >= 6)
      .sort((a, b) => b.score - a.score);
    const [best, second] = candidates;
    const before = photos.slice(0, positions.get(photo)).findLast((item) => item.description!.view === "front");
    const hint = before ? ` Se tomó después de ${before.originalName}.` : "";
    if (!best) {
      unassigned.set(photo, `No hay un frente con rasgos coincidentes suficientes.${hint}`);
      continue;
    }
    if (second && best.score - second.score < 3) {
      unassigned.set(photo, `Coincide con más de una prenda. Confirma si son gemelas.${hint}`);
      const tied = candidates.filter(({ score }) => best.score - score < 3);
      // A generic clue ties half the batch; a note on every garment would hide the useful ones.
      if (tied.length <= MAX_TIED_NOTES) {
        for (const { group } of tied) group.doubts.push(`Coincidencia ambigua con ${photo.originalName}.`);
      }
      continue;
    }
    add(best.group, photo);
  }

  for (const group of groups) {
    if (!group.photos.some((photo) => photo.description?.view === "detail")) {
      group.doubts.push("Falta una foto de detalle para el análisis.");
    }
  }
  return { groups, unassigned };
}
