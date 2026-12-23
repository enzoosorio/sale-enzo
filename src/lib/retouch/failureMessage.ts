import { RetouchError } from "./types";

const GEMINI_HTTP = /^Gemini devolvió un error \((\d{3})\)$/;

/**
 * What the admin reads when ironing fails. RetouchError messages are written by us, so they are safe to show;
 * anything else (database, storage, network internals) stays in the server log.
 */
export function ironFailureMessage(error: unknown): string {
  return `No se pudo planchar: ${reason(error)}. Se conserva el recorte.`;
}

function reason(error: unknown): string {
  if (error instanceof Error && error.name === "TimeoutError") return "el modelo tardó demasiado en responder";
  if (!(error instanceof RetouchError)) return "error inesperado del servidor (revisa el log)";

  const status = Number(GEMINI_HTTP.exec(error.message)?.[1]);
  if (!status) return error.message;
  if (status === 402) return "Gemini sin saldo o con un pago pendiente (402)";
  if (status === 401 || status === 403) return `Gemini rechazó la clave de API (${status})`;
  if (status >= 500) return `Gemini no está disponible ahora (${status})`;
  return error.message;
}
