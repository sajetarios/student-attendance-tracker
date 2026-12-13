-- Preserve existing issued QR credentials. Repair only missing credentials once,
-- under the migration runner's transaction/advisory lock, rather than at each boot.
ALTER TABLE students ALTER COLUMN qr_token SET DEFAULT gen_random_uuid();
UPDATE students SET qr_token=gen_random_uuid() WHERE qr_token IS NULL;
