import { NextResponse } from "next/server";
import { z } from "zod";
import { getAdminUserId } from "@/lib/auth/isAdmin";
import { presignPut } from "@/lib/r2";
import { bucketForKind, imageKey, ORIGINAL_IMAGE_EXTENSIONS } from "@/lib/storage/keys";
import { draftCategorySlug, staging } from "@/lib/staging/db";

const BodySchema = z.object({
  draftId: z.uuid(),
  imageId: z.uuid(),
  position: z.number().int().min(0).max(2_147_483_647),
  originalContentType: z.custom<keyof typeof ORIGINAL_IMAGE_EXTENSIONS>(
    (type) => typeof type === "string" && Object.hasOwn(ORIGINAL_IMAGE_EXTENSIONS, type),
    "Formato de foto no compatible",
  ).optional(),
});

/**
 * Presigned PUT URL for one photo's original. That is all a browser uploads:
 * renditions are written server-side or by the processor. The key is computed
 * from the draft's sku + category so the client can't write elsewhere.
 */
export async function POST(req: Request) {
  if (!(await getAdminUserId())) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const parsed = BodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.message }, { status: 400 });
  }
  const { draftId, imageId, position, originalContentType = "image/jpeg" } = parsed.data;

  const [{ data: draft, error }, { data: image }] = await Promise.all([
    staging().from("product_drafts").select("sku, category_id").eq("id", draftId).maybeSingle(),
    staging().from("draft_images").select("draft_id, position").eq("id", imageId).maybeSingle(),
  ]);
  if (error || !draft) return NextResponse.json({ error: "Draft not found" }, { status: 404 });
  if (!image || image.draft_id !== draftId || image.position !== position) {
    return NextResponse.json({ error: "Image not found" }, { status: 404 });
  }

  const category = await draftCategorySlug(draft);
  const key = imageKey("original", category, draft.sku, position)
    .replace(/\.jpg$/, `-${imageId}.${ORIGINAL_IMAGE_EXTENSIONS[originalContentType]}`);
  const url = await presignPut(bucketForKind("original"), key, originalContentType);

  return NextResponse.json({ upload: { kind: "original", key, url, contentType: originalContentType } });
}
