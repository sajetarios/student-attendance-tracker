-- Additive aggregate-only telemetry. Pre-release attribution remains unknown.
ALTER TABLE platform_usage_samples ADD COLUMN module_bytes jsonb
 CHECK (module_bytes IS NULL OR jsonb_typeof(module_bytes) = 'object');
-- Existing RLS and revoked public/client grants remain in force.
