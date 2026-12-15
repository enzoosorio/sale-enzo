import { NextResponse } from "next/server";
import { z } from "zod";
import { getAdminUserId } from "@/lib/auth/isAdmin";
import { analyzeDraftPhotos, PhotoAnalysisError } from "@/lib/catalog/analyzeDraftPhotos";
import { diffUsage, formatUsageReport, usageTracker } from "@/lib/openaiUsage";
import { supabaseAdmin } from "@/utils/supabase/supabase-admin";

export const runtime = "nodejs";
/** One vision call takes 5-8 s (measured on 14 photos); leave room for a slow model day. Same as /retouch. */
export const maxDuration = 60;

const BodySchema = z.object({
  draftId: z.uuid(),
});

export async function POST(req: Request) {
  if (!(await getAdminUserId())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const parsed = BodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.message }, { status: 400 });

  try {
    const before = usageTracker.snapshot();
    const result = await analyzeDraftPhotos(supabaseAdmin, parsed.data.draftId);
    // Logging only. Approximate if other analyses ran at the same time in this process.
    console.info(formatUsageReport(diffUsage(usageTracker.snapshot(), before), 1));
    return NextResponse.json(result);
  } catch (error) {
    if (error instanceof PhotoAnalysisError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    const message = error instanceof Error ? error.message : "Falló el análisis de las fotos.";
    console.error("analyze-photos failed:", message);
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
