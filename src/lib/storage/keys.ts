/**
 * R2 object key layout, shared by client workers and server routes.
 *   originals/{category}/{sku}/{n}-{imageId}.{ext} (private bucket)
 *   cutout/{category}/{sku}/{n}.webp              (public bucket, full resolution)
 *   web/{category}/{sku}/{n}.webp                 (public bucket, compressed)
 *   ironed/{category}/{sku}/{n}-v{ver}.webp       (public bucket, ironed full)
 *   ironed-web/{category}/{sku}/{n}-v{ver}.webp   (public bucket, ironed compressed)
 *
 * Public media is served with `immutable` one-year caching, so a rendition that
 * can be regenerated (ironed) carries a version in its key instead of being overwritten.
 */

export type ImageKind = "original" | "cutout" | "web" | "ironed" | "ironed-web";

export const ORIGINAL_IMAGE_EXTENSIONS = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/avif": "avif",
  "image/heic": "heic",
  "image/heif": "heif",
} as const;

const PREFIX: Record<ImageKind, string> = {
  original: "originals",
  cutout: "cutout",
  web: "web",
  ironed: "ironed",
  "ironed-web": "ironed-web",
};

/** Kinds whose key carries a generation number. */
export const isVersionedKind = (kind: ImageKind): boolean => kind === "ironed" || kind === "ironed-web";

const SAFE_SEGMENT = /^[a-z0-9][a-z0-9-]*$/i;

export function imageKey(
  kind: ImageKind,
  categorySlug: string,
  sku: string,
  position: number,
  version?: number,
): string {
  const category = SAFE_SEGMENT.test(categorySlug) ? categorySlug : "uncategorized";
  const ext = kind === "original" ? "jpg" : "webp";
  if (isVersionedKind(kind)) {
    if (!Number.isInteger(version) || (version as number) < 1) throw new Error(`${kind} keys need a version >= 1`);
    return `${PREFIX[kind]}/${category}/${sku}/${position}-v${version}.${ext}`;
  }
  return `${PREFIX[kind]}/${category}/${sku}/${position}.${ext}`;
}

/** The key must belong to this sku and have the expected shape. */
export function isKeyForSku(key: string, sku: string): boolean {
  const original = key.match(/^originals\/[a-z0-9-]+\/([A-Z]{2}-\d{4,})\/\d+(?:-[a-f0-9-]{36}\.(?:jpg|png|webp|gif|avif|heic|heif)|\.jpg)$/i);
  if (original) return original[1] === sku;
  const m = key.match(
    /^(cutout|web|ironed|ironed-web)\/([a-z0-9-]+)\/([A-Z]{2}-\d{4,})\/\d+(?:(-v\d{1,2})|(-[a-f0-9-]{36}))?\.webp$/i,
  );
  if (!m || m[3] !== sku) return false;
  const [, prefix, , , version] = m;
  const versioned = prefix === "ironed" || prefix === "ironed-web";
  return versioned === !!version;
}

export const bucketForKind = (kind: ImageKind): "originals" | "media" =>
  kind === "original" ? "originals" : "media";

/** Derive both immutable output keys from the original's category and SKU. */
export function freshRenditionKeys(original: string, sku: string, position: number, generation: string) {
  if (!original.startsWith("originals/") || !isKeyForSku(original, sku)) {
    throw new Error("La ubicación del original no corresponde al borrador.");
  }
  const category = original.split("/")[1];
  const withGeneration = (kind: "cutout" | "web") =>
    imageKey(kind, category, sku, position).replace(/\.webp$/, `-${generation}.webp`);
  return { cutout_key: withGeneration("cutout"), cutout_web_key: withGeneration("web") };
}
