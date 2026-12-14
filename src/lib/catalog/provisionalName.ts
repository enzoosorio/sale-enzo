/**
 * A plain name ("Polo Nike azul") composed from what the draft already knows:
 * garment type, brand and the color taken from the cutout. No model call.
 *
 * It is only ever a suggestion: nothing writes it without the owner accepting it,
 * and unnamed drafts stay unnamed so they don't pollute the AI catalog context.
 */

type Color =
  | "negro" | "blanco" | "gris" | "rojo" | "naranja" | "amarillo" | "verde"
  | "celeste" | "azul" | "azul marino" | "morado" | "rosado" | "marrón" | "beige";

const FEMININE: Partial<Record<Color, string>> = {
  negro: "negra",
  blanco: "blanca",
  rojo: "roja",
  amarillo: "amarilla",
  morado: "morada",
  rosado: "rosada",
};

/** Closest everyday color word for a hex value. */
export function basicColorName(hex: string | null | undefined): Color | null {
  const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex ?? "");
  if (!match) return null;
  const [r, g, b] = match.slice(1).map((c) => parseInt(c, 16) / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  const light = (max + min) / 2;
  const saturation = delta === 0 ? 0 : delta / (1 - Math.abs(2 * light - 1));

  if (light <= 0.12 || (light <= 0.22 && saturation < 0.25)) return "negro";
  if (light >= 0.93 || (light >= 0.82 && saturation < 0.2)) return "blanco";
  if (saturation < 0.12) return "gris";

  const sector = max === r ? ((g - b) / delta) % 6 : max === g ? (b - r) / delta + 2 : (r - g) / delta + 4;
  const hue = (sector * 60 + 360) % 360;

  if (hue < 15 || hue >= 345) return light > 0.7 ? "rosado" : "rojo";
  if (hue < 65) {
    if (light < 0.38) return "marrón";
    if (saturation < 0.55 && light > 0.55) return "beige";
    return hue < 45 ? "naranja" : "amarillo";
  }
  if (hue < 170) return "verde";
  if (hue < 200) return "celeste";
  if (hue < 255) {
    if (light < 0.3) return "azul marino";
    return light > 0.68 ? "celeste" : "azul";
  }
  return hue < 290 ? "morado" : "rosado";
}

/** "Polos manga corta" → "Polo"; "Pantalones y Joggers" → "Pantalón". */
/** In Peru the owner says "polo", never "polera" (DB category names still say "Poleras"). */
const PERU_WORDS: Array<[RegExp, string]> = [[/^polera(s)?$/i, "Polo"]];

export function garmentType(categoryName: string | null | undefined): string | null {
  const word = categoryName?.trim().split(/\s+/)[0];
  if (!word) return null;
  for (const [pattern, replacement] of PERU_WORDS) if (pattern.test(word)) return replacement;
  if (/ones$/i.test(word)) return word.replace(/ones$/i, "ón");
  return word.replace(/s$/i, "");
}

export function provisionalName(input: {
  subcategoryName: string | null | undefined;
  brand: string | null | undefined;
  colorHex: string | null | undefined;
  photo?: { garmentType?: string; mainColor?: string };
}): string | null {
  const photoType = input.photo?.garmentType?.trim().slice(0, 80);
  const type = garmentType(input.subcategoryName)
    || (photoType ? photoType[0].toUpperCase() + photoType.slice(1) : input.photo ? "Prenda" : null);
  const brand = input.brand?.trim() || null;
  const color = basicColorName(input.colorHex) ?? input.photo?.mainColor?.trim().slice(0, 40);
  // The type alone ("Polo") names nothing.
  if (!type || (!brand && !color)) return null;
  const agreed = color && /^\S+a(?:\s|$)/i.test(type) ? (FEMININE[color as Color] ?? color) : color;
  return [type, brand, agreed].filter(Boolean).join(" ");
}
