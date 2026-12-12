import type { ManifestPhoto } from "./manifest";

const normalized = (text: string) => text.toLowerCase().normalize("NFD").replace(/\p{Diacritic}/gu, "")
  .replace(/[^a-z0-9]+/g, " ").trim();

/** Brands the describer already named in this batch, spelled the way it spelled them most often. */
export function batchBrands(photos: readonly ManifestPhoto[]): string[] {
  const spellings = new Map<string, Map<string, number>>();
  for (const brand of photos.map((photo) => photo.description?.brand?.trim())) {
    const key = brand ? normalized(brand) : "";
    if (!key) continue;
    const counts = spellings.get(key) ?? new Map<string, number>();
    counts.set(brand!, (counts.get(brand!) ?? 0) + 1);
    spellings.set(key, counts);
  }
  return [...spellings.values()].map((counts) => [...counts].sort((a, b) => b[1] - a[1])[0][0]);
}

/**
 * The one known brand that appears, as whole words, in the text read from a photo.
 * Null when none matches or when two different brands do: that is left to the owner.
 */
export function brandFromText(visibleText: readonly string[], brands: readonly string[]): string | null {
  const text = ` ${visibleText.map(normalized).filter(Boolean).join(" | ")} `;
  const found = new Set(brands.filter((brand) => {
    const key = normalized(brand);
    return key && text.includes(` ${key} `);
  }));
  return found.size === 1 ? [...found][0] : null;
}

/**
 * Fills `brand` where the describer read a brand name in the photo but left the field empty
 * (the NIKE waistband on a pair of shorts). It only names brands that this batch already
 * produced for other photos, so it never invents one. Safe to run again. Returns how many it filled.
 */
export function completeBrands(photos: readonly ManifestPhoto[]): number {
  const brands = batchBrands(photos);
  let filled = 0;
  for (const photo of photos) {
    const description = photo.description;
    if (!description || description.brand?.trim()) continue;
    const brand = brandFromText(description.visibleText, brands);
    if (!brand) continue;
    description.brand = brand;
    filled++;
  }
  return filled;
}
