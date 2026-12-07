import { z } from "zod";

const DriveImportSchema = z.object({
  kind: z.literal("drive-import"),
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  batch: z.string(),
  folder: z.string(),
  suggestedName: z.string().min(1),
  complete: z.boolean(),
});

export type DriveImport = z.infer<typeof DriveImportSchema>;

export function driveImportSource(source: unknown): DriveImport | null {
  const parsed = DriveImportSchema.safeParse(source);
  return parsed.success ? parsed.data : null;
}

export const IMPORT_INCOMPLETE = "Faltan originales de la importación. Vuelve a ejecutar el importador antes de publicar.";
