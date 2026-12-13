-- Durable, school-scoped idempotency receipts for unified offline synchronization.
-- Additive-only: preserves all existing attendance, DTR, leave, OB and SF2 data.
CREATE TABLE IF NOT EXISTS offline_sync_receipts (
 receipt_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 school_id uuid NOT NULL REFERENCES schools(school_id),
 operation_id text NOT NULL CHECK(length(trim(operation_id)) BETWEEN 8 AND 160),
 actor_type text NOT NULL CHECK(actor_type IN ('SCHOOL_USER','STUDENT')),
 actor_id text NOT NULL CHECK(length(trim(actor_id)) BETWEEN 1 AND 160),
 operation_type text NOT NULL CHECK(operation_type IN ('QR_SCAN','MANUAL_MARKS','REGISTER_SIGNOFF','GATE_OBSERVATION','STUDENT_OFFLINE_QR')),
 payload_sha256 text NOT NULL CHECK(payload_sha256 ~ '^[a-f0-9]{64}$'),
 outcome text NOT NULL CHECK(outcome IN ('ACCEPTED','REVIEW_REQUIRED','DUPLICATE','REJECTED')),
 details jsonb NOT NULL DEFAULT '{}'::jsonb,
 received_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(school_id, operation_id)
);

CREATE INDEX IF NOT EXISTS offline_sync_receipts_actor_idx
 ON offline_sync_receipts(school_id, actor_type, actor_id, received_at DESC);

ALTER TABLE offline_sync_receipts ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
 IF EXISTS (SELECT FROM pg_roles WHERE rolname='anon') THEN
  REVOKE ALL ON TABLE offline_sync_receipts FROM anon;
 END IF;
 IF EXISTS (SELECT FROM pg_roles WHERE rolname='authenticated') THEN
  REVOKE ALL ON TABLE offline_sync_receipts FROM authenticated;
 END IF;
END $$;
