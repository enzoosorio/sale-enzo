import { describe, expect, it } from "vitest";

import { ironFailureMessage } from "./failureMessage";
import { RetouchError } from "./types";

describe("ironFailureMessage", () => {
  it("explains Gemini HTTP errors", () => {
    expect(ironFailureMessage(new RetouchError("Gemini devolvió un error (402)", 402))).toContain("sin saldo");
    expect(ironFailureMessage(new RetouchError("Gemini devolvió un error (403)", 403))).toContain("clave de API");
    expect(ironFailureMessage(new RetouchError("Gemini devolvió un error (503)", 503))).toContain("no está disponible");
  });

  it("shows our own messages", () => {
    expect(ironFailureMessage(new RetouchError("ComfyUI no pudo generar la guía", 502))).toBe(
      "No se pudo planchar: ComfyUI no pudo generar la guía. Se conserva el recorte.",
    );
  });

  it("hides internal errors and names timeouts", () => {
    expect(ironFailureMessage(new Error("duplicate key in draft_images"))).not.toContain("draft_images");
    expect(ironFailureMessage(new DOMException("aborted", "TimeoutError"))).toContain("tardó demasiado");
  });
});
