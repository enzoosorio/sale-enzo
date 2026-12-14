-- Owner-resettable ironing attempts.
-- ironed_version never goes back: it is the version suffix of the immutable R2 keys
-- (ironed/.../1-v1.webp) and the cache stamp of the public media URLs. Resetting it would reuse
-- keys and show stale cached renditions. The attempts that count toward the per-photo cap are
--   ironed_version - iron_attempts_base
-- and "Reiniciar intentos" just moves the base up to the current version.

alter table staging.draft_images
  add column if not exists iron_attempts_base integer not null default 0 check (iron_attempts_base >= 0);
