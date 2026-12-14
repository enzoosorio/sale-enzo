import { z } from "zod";

/**
 * How hard the guide may push the light of a photo (see lightGain). Two validated presets and a
 * bounded custom setting, so nobody can loosen the rules past what was looked at.
 */
export interface IronTuning {
  /** A wrinkle may brighten or dim a pixel by at most exp(+/-limit): 0.6 is about x1.8 and x0.55. */
  limit: number;
  /** Chromaticity difference between guide and photo where the correction starts to fade, and where it is gone. */
  chromaFade: readonly [number, number];
  /** Distance in px (for a 1000 px garment) from the silhouette where the correction is off. */
  edgeMargin: number;
}

export const IRON_PRESETS = {
  standard: { limit: 0.6, chromaFade: [0.05, 0.12], edgeMargin: 14 },
  // The retry: more light, trusts the guide's color more, reaches closer to the silhouette.
  // On strongly saturated cloth it can leave vivid creases.
  strong: { limit: 1.0, chromaFade: [0.12, 0.3], edgeMargin: 6 },
} as const satisfies Record<string, IronTuning>;

export type IronStrength = keyof typeof IRON_PRESETS;

/** Bounds of the custom setting: a little past "strong" and never past it where it protects. */
export const CUSTOM_LIMITS = {
  limit: [0.2, 1.2],
  chromaLow: [0.02, 0.2],
  chromaHigh: [0.05, 0.4],
  edgeMargin: [2, 30],
} as const;

export const customTuningSchema = z.object({
  limit: z.number().min(CUSTOM_LIMITS.limit[0]).max(CUSTOM_LIMITS.limit[1]),
  chromaLow: z.number().min(CUSTOM_LIMITS.chromaLow[0]).max(CUSTOM_LIMITS.chromaLow[1]),
  chromaHigh: z.number().min(CUSTOM_LIMITS.chromaHigh[0]).max(CUSTOM_LIMITS.chromaHigh[1]),
  edgeMargin: z.number().int().min(CUSTOM_LIMITS.edgeMargin[0]).max(CUSTOM_LIMITS.edgeMargin[1]),
}).refine((value) => value.chromaHigh >= value.chromaLow + 0.02, {
  message: "El final del desvanecido de color debe superar su inicio por al menos 0,02.",
});

export type CustomTuning = z.infer<typeof customTuningSchema>;

const coordinate = z.number().min(0).max(1000);
/** A zone to keep untouched, as [ymin, xmin, ymax, xmax] normalized 0-1000 over the cutout. */
export const protectedZoneSchema = z.tuple([coordinate, coordinate, coordinate, coordinate])
  .refine(([y0, x0, y1, x1]) => y1 > y0 && x1 > x0, { message: "La zona debe tener área." });
export const MAX_PROTECTED_ZONES = 20;

/** What a person asks for: a preset, or custom numbers, plus zones to keep as they are. */
export const ironRequestSchema = z.object({
  strength: z.enum(["standard", "strong", "custom"]).default("standard"),
  custom: customTuningSchema.optional(),
  zones: z.array(protectedZoneSchema).max(MAX_PROTECTED_ZONES).default([]),
}).refine((request) => request.strength !== "custom" || !!request.custom, {
  message: "El ajuste personalizado necesita sus valores.",
  path: ["custom"],
});

export type IronRequest = z.infer<typeof ironRequestSchema>;

export function resolveTuning(request: Pick<IronRequest, "strength" | "custom">): IronTuning {
  if (request.strength !== "custom") return IRON_PRESETS[request.strength];
  const { limit, chromaLow, chromaHigh, edgeMargin } = request.custom!;
  return { limit, chromaFade: [chromaLow, chromaHigh], edgeMargin };
}

/** The numbers of a preset in the shape the custom form uses, to start a custom setting from it. */
export function presetAsCustom(strength: IronStrength): CustomTuning {
  const { limit, chromaFade, edgeMargin } = IRON_PRESETS[strength];
  return { limit, chromaLow: chromaFade[0], chromaHigh: chromaFade[1], edgeMargin };
}
