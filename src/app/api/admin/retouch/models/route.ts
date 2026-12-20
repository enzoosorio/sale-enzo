import { NextResponse } from "next/server";
import { getAdminUserId } from "@/lib/auth/isAdmin";
import { localQwenStatus } from "@/lib/retouch/comfyLocal";
import { protectedIronEnabled } from "@/lib/retouch/config";
import { IRON_MODELS, type IronModelId, type IronModelStatus } from "@/lib/retouch/models";

export const runtime = "nodejs";

/** Which ironing models this server can run right now, for the picker. */
export async function GET() {
  if (!(await getAdminUserId())) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const local = await localQwenStatus();
  const geminiReady = protectedIronEnabled();
  const models: IronModelStatus[] = (Object.keys(IRON_MODELS) as IronModelId[]).map((id) => {
    const { label, detail, local: needsGpu } = IRON_MODELS[id];
    const status = needsGpu
      ? local
      : { available: geminiReady, reason: geminiReady ? undefined : "El planchado protegido está pendiente de validación." };
    return { id, label, detail, available: status.available, reason: status.reason };
  });
  return NextResponse.json({ models });
}
