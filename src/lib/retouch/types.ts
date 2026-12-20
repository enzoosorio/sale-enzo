/**
 * "Planchado": smooths the small wrinkles left after ironing a garment.
 * It is a generative edit, so a provider must never be trusted blindly: the
 * result goes through an automatic comparison and the owner's approval.
 */

export type RetouchProviderName = "gemini" | "photoroom" | "qwen-local";

export interface RetouchImage {
  bytes: Uint8Array;
  /** image/jpeg | image/png | image/webp */
  mime: string;
}

export interface RetouchProvider {
  readonly name: RetouchProviderName;
  iron(input: RetouchImage): Promise<RetouchImage>;
}

/** ymin, xmin, ymax, xmax, normalized to 0–1000. */
export type ProtectionBox = [number, number, number, number];

/**
 * A provider usable by protected ironing: it must also locate what ironing may
 * never touch (logos, text, labels and real wear). The app only uses this one;
 * plain providers are left for the offline evaluation script.
 */
export interface ProtectedRetouchProvider extends RetouchProvider {
  protect(input: RetouchImage): Promise<ProtectionBox[]>;
}

/** Network or provider failure. */
export class RetouchError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}
