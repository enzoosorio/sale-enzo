/** Enable only after reviewing the protected result on original garment photos. */
export function protectedIronEnabled() {
  return process.env.CAPTURE_PROTECTED_IRON === "true" && Boolean(process.env.GEMINI_API_KEY);
}
