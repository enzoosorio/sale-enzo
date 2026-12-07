import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { withoutRetiredRequirements } from "@/lib/catalog/schema";
import type { DraftWithImages } from "@/types/staging";

export async function readDraft(client: SupabaseClient, id: string): Promise<DraftWithImages | null> {
  const { data, error } = await client.schema("staging")
    .from("product_drafts")
    .select("*, images:draft_images(*)")
    .eq("id", id)
    .order("position", { referencedTable: "draft_images", ascending: true })
    .maybeSingle();
  if (error) throw new Error(`getDraft: ${error.message}`);
  const draft = data as DraftWithImages | null;
  return draft && { ...draft, missing_fields: withoutRetiredRequirements(draft.missing_fields) };
}
