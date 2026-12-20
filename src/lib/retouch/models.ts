import { z } from "zod";

/**
 * Which model produces the ironing guide. Strength (H / H+) is a separate axis, see tuning.ts: it only
 * changes how the guide's light is blended, so it never needs a new guide. Choosing another model does.
 * S7 (docs/IRON_MODEL_RESEARCH.md): Nano Banana 2.1 is the default; Qwen is a free local fallback for
 * reprocessing, available only when this machine has a GPU running ComfyUI.
 */
export const IRON_MODELS = {
  "nano-banana-2.1": {
    label: "Nano Banana 2.1 (Gemini)",
    detail: "Unos 11 s por foto. Gemini cobra por el procesamiento.",
    local: false,
  },
  "qwen-local": {
    label: "Qwen Edit 2511 (GPU local)",
    detail: "Sin costo de API, pero tarda unos 5 a 7 minutos por foto y ocupa la tarjeta gráfica de este equipo.",
    local: true,
  },
} as const;

export type IronModelId = keyof typeof IRON_MODELS;
export const DEFAULT_IRON_MODEL: IronModelId = "nano-banana-2.1";

export const ironModelSchema = z.enum(["nano-banana-2.1", "qwen-local"]).default(DEFAULT_IRON_MODEL);

/** What the picker needs to know about a model on this server. */
export interface IronModelStatus {
  id: IronModelId;
  label: string;
  detail: string;
  available: boolean;
  /** Why it is not available, in the owner's words. */
  reason?: string;
}
