export interface ColorBackupEntry {
  id: string;
  main_color_hex: string | null;
  secondary_colors: string[] | null;
}

/** Backup file: colors of each draft as they were before a recompute, by SKU. */
export type ColorBackup = Record<string, ColorBackupEntry>;

const HEX = /^#[0-9a-f]{6}$/i;

/** Parses and validates a backup file; throws on anything that is not a clean backup. */
export function parseColorBackup(json: string): ColorBackup {
  const raw: unknown = JSON.parse(json);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("El respaldo no es un objeto por SKU.");
  for (const [sku, entry] of Object.entries(raw as Record<string, Partial<ColorBackupEntry>>)) {
    const colors = [entry?.main_color_hex ?? null, ...(entry?.secondary_colors ?? [])];
    if (typeof entry?.id !== "string" || !colors.every((c) => c === null || HEX.test(c))) {
      throw new Error(`Respaldo inválido en ${sku}.`);
    }
  }
  return raw as ColorBackup;
}

/** True when the draft's colors already equal the backup's (nothing to restore). */
export function sameColors(
  current: { main_color_hex: string | null; secondary_colors: string[] | null },
  entry: ColorBackupEntry,
): boolean {
  return current.main_color_hex === entry.main_color_hex && (current.secondary_colors ?? []).join() === (entry.secondary_colors ?? []).join();
}
