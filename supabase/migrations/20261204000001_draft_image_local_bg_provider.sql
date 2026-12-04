-- Cutouts are made by a processor on the owner's PC: allow it as a provider.
-- `imgly` and `replicate` stay valid for the photos already captured.
-- Without `if exists` on purpose: if the constraint has another name, this must fail loudly.

alter table staging.draft_images
  drop constraint draft_images_bg_provider_check,
  add constraint draft_images_bg_provider_check check (bg_provider in ('imgly', 'replicate', 'local'));
