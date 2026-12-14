import { NextResponse } from "next/server";
import { z } from "zod";
import { getAdminUserId } from "@/lib/auth/isAdmin";
import { getObjectBytes } from "@/lib/r2";
import { shippedKeys } from "@/lib/staging/draftToPreview";
import { staging } from "@/lib/staging/db";
import type { DraftImageRow } from "@/types/staging";

export const runtime = "nodejs";

const QuerySchema = z.object({ draftId: z.uuid(), imageId: z.uuid() });

/**
 * The web rendition of one draft photo, served from our own origin. The color
 * picker reads its pixels through a canvas, which the browser only allows for
 * same-origin (or CORS-enabled) images; the public media bucket sends no CORS headers.
 * The key is resolved from the image row, never taken from the request.
 */
export async function GET(req: Request) {
  if (!(await getAdminUserId())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const params = Object.fromEntries(new URL(req.url).searchParams);
  const parsed = QuerySchema.safeParse(params);
  if (!parsed.success) return NextResponse.json({ error: parsed.error.message }, { status: 400 });

  const { data } = await staging().from("draft_images").select("*").eq("id", parsed.data.imageId).maybeSingle();
  const image = data as DraftImageRow | null;
  const key = image && image.draft_id === parsed.data.draftId ? shippedKeys(image).web : null;
  if (!key) return NextResponse.json({ error: "Photo not found" }, { status: 404 });

  const { bytes, contentType } = await getObjectBytes("media", key);
  return new Response(Buffer.from(bytes), {
    headers: { "Content-Type": contentType, "Cache-Control": "private, max-age=3600" },
  });
}
