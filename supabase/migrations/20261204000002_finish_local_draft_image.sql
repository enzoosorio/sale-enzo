-- A lease is the timestamp returned by the claim. A reclaimed job must not
-- write its predecessor's result, even if it still points at the same original.
create function staging.finish_local_draft_image(
  image_id uuid, draft_id_arg uuid, claim_at timestamptz, original_key_arg text,
  rendition jsonb, draft_read_at timestamptz, computed_missing_fields text[]
) returns text
language plpgsql
security invoker
set search_path = ''
as $$
declare
  draft staging.product_drafts%rowtype;
  image staging.draft_images%rowtype;
  colors text[];
begin
  select * into draft from staging.product_drafts
  where id = draft_id_arg and status not in ('published', 'discarded')
  for update;
  if not found then return 'lost'; end if;

  select * into image from staging.draft_images
  where id = image_id and draft_id = draft_id_arg and status = 'processing'
    and updated_at = claim_at and original_key = original_key_arg
  for update;
  if not found then return 'lost'; end if;

  select coalesce(array_agg(color order by position), '{}'::text[]) into colors
  from pg_catalog.jsonb_array_elements_text(rendition->'dominant_colors') with ordinality as c(color, position);

  if image.is_main and cardinality(colors) > 0
    and draft.field_source->>'main_color_hex' is distinct from 'user' then
    if draft.updated_at is distinct from draft_read_at or computed_missing_fields is null then
      return 'retry';
    end if;
    update staging.product_drafts set main_color_hex = colors[1],
      secondary_colors = coalesce(colors[2:4], '{}'::text[]), missing_fields = computed_missing_fields
    where id = draft_id_arg;
  end if;

  update staging.draft_images set
    cutout_key = rendition->>'cutout_key',
    cutout_web_key = rendition->>'cutout_web_key',
    width = (rendition->>'width')::integer,
    height = (rendition->>'height')::integer,
    bytes_cutout = (rendition->>'bytes_cutout')::integer,
    bytes_web = (rendition->>'bytes_web')::integer,
    dominant_colors = colors,
    cutout_quality = nullif(rendition->'cutout_quality', 'null'::jsonb),
    needs_review = (rendition->>'needs_review')::boolean,
    bg_provider = rendition->>'bg_provider',
    status = 'done',
    error = null
  where id = image_id;
  return 'done';
end;
$$;

revoke all on function staging.finish_local_draft_image(uuid, uuid, timestamptz, text, jsonb, timestamptz, text[]) from public;
grant execute on function staging.finish_local_draft_image(uuid, uuid, timestamptz, text, jsonb, timestamptz, text[]) to authenticated;
