-- Additive offline-first Teacher Lunch QR attendance schema.
-- Preserves all existing staff DTR, lunch challenge, leave, OB, and offline sync tables.

-- 1. Extend offline_sync_receipts.operation_type to include LUNCH_OFFLINE_QR.
DO $$
DECLARE
  constraint_name text;
BEGIN
  SELECT c.conname INTO constraint_name
  FROM pg_constraint c
  JOIN pg_class t ON t.oid = c.conrelid
  WHERE t.relname = 'offline_sync_receipts'
    AND c.contype = 'c'
    AND pg_get_constraintdef(c.oid) ILIKE '%operation_type%'
    AND pg_get_constraintdef(c.oid) ILIKE '%STUDENT_OFFLINE_QR%'
  LIMIT 1;

  IF constraint_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE offline_sync_receipts DROP CONSTRAINT %I', constraint_name);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
    WHERE t.relname = 'offline_sync_receipts'
      AND c.conname = 'offline_sync_receipts_operation_type_check'
  ) THEN
    ALTER TABLE offline_sync_receipts
      ADD CONSTRAINT offline_sync_receipts_operation_type_check
      CHECK (operation_type IN (
        'QR_SCAN',
        'MANUAL_MARKS',
        'REGISTER_SIGNOFF',
        'GATE_OBSERVATION',
        'STUDENT_OFFLINE_QR',
        'LUNCH_OFFLINE_QR'
      ));
  END IF;
END $$;

-- 2. Server-issued bounded offline Lunch QR presenter grants (public metadata only; never stores private keys).
CREATE TABLE IF NOT EXISTS staff_lunch_offline_grants (
  grant_id UUID PRIMARY KEY,
  school_id UUID NOT NULL REFERENCES schools(school_id) ON DELETE CASCADE,
  assignment_id UUID NOT NULL,
  presenter_user_id UUID NOT NULL,
  department_id UUID NOT NULL,
  school_date DATE NOT NULL,
  dtr_slot TEXT NOT NULL CHECK (dtr_slot IN ('AM_OUT', 'PM_IN')),
  device_thumbprint TEXT NOT NULL CHECK (length(device_thumbprint) BETWEEN 16 AND 128),
  location_policy_version TEXT NOT NULL CHECK (length(location_policy_version) BETWEEN 8 AND 128),
  issued_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  CHECK (expires_at > issued_at AND expires_at <= issued_at + INTERVAL '12 hours'),
  UNIQUE (school_id, grant_id),
  FOREIGN KEY (school_id, assignment_id)
    REFERENCES staff_lunch_presenter_assignments(school_id, assignment_id) ON DELETE RESTRICT,
  FOREIGN KEY (school_id, presenter_user_id)
    REFERENCES school_users(school_id, user_id) ON DELETE RESTRICT,
  FOREIGN KEY (school_id, department_id)
    REFERENCES school_departments(school_id, department_id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS staff_lunch_offline_grants_lookup_idx
  ON staff_lunch_offline_grants(school_id, presenter_user_id, school_date, dtr_slot)
  WHERE revoked_at IS NULL;

CREATE INDEX IF NOT EXISTS staff_lunch_offline_grants_dept_idx
  ON staff_lunch_offline_grants(school_id, department_id, school_date)
  WHERE revoked_at IS NULL;

-- 3. Offline Lunch QR redemption ledger & nonce replay guard.
CREATE TABLE IF NOT EXISTS staff_lunch_offline_redemptions (
  redemption_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id UUID NOT NULL REFERENCES schools(school_id) ON DELETE CASCADE,
  grant_id UUID NOT NULL,
  token_nonce TEXT NOT NULL CHECK (length(token_nonce) BETWEEN 12 AND 64),
  operation_id TEXT NOT NULL CHECK (length(trim(operation_id)) BETWEEN 8 AND 160),
  staff_user_id UUID NOT NULL,
  dtr_slot TEXT NOT NULL CHECK (dtr_slot IN ('AM_OUT', 'PM_IN')),
  school_date DATE NOT NULL,
  event_id UUID,
  token_issued_at TIMESTAMPTZ NOT NULL,
  captured_at_device TIMESTAMPTZ NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('VERIFIED', 'PENDING_VERIFICATION', 'DUPLICATE', 'REJECTED')),
  flags JSONB NOT NULL DEFAULT '[]'::jsonb,
  location_evidence JSONB NOT NULL DEFAULT '{}'::jsonb,
  sync_latency_ms INTEGER CHECK (sync_latency_ms IS NULL OR sync_latency_ms >= 0),
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (school_id, operation_id),
  UNIQUE (school_id, grant_id, token_nonce, staff_user_id),
  FOREIGN KEY (school_id, grant_id)
    REFERENCES staff_lunch_offline_grants(school_id, grant_id) ON DELETE RESTRICT,
  FOREIGN KEY (school_id, staff_user_id)
    REFERENCES school_users(school_id, user_id) ON DELETE RESTRICT,
  FOREIGN KEY (school_id, event_id)
    REFERENCES staff_attendance_events(school_id, event_id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS staff_lunch_offline_redemptions_day_idx
  ON staff_lunch_offline_redemptions(school_id, school_date, received_at DESC);

CREATE INDEX IF NOT EXISTS staff_lunch_offline_redemptions_received_idx
  ON staff_lunch_offline_redemptions(received_at DESC);

-- 4. Bounded aggregate telemetry counters for Super Admin Lunch QR reliability monitoring.
CREATE TABLE IF NOT EXISTS system_reliability_lunch_events (
  bucket TIMESTAMPTZ NOT NULL,
  school_id UUID NOT NULL REFERENCES schools(school_id) ON DELETE CASCADE,
  metric_key TEXT NOT NULL CHECK (metric_key IN (
    'PRESENTER_GRANT_ISSUED',
    'PRESENTER_GRANT_FAILED',
    'QR_GEN_FAILED',
    'QR_VALIDATION_FAILED',
    'LOCATION_FAILED',
    'STORAGE_FAILED',
    'DEVICE_COMPAT_FAILED',
    'AUTH_EXPIRED'
  )),
  count INTEGER NOT NULL DEFAULT 1 CHECK (count > 0),
  PRIMARY KEY (bucket, school_id, metric_key)
);

CREATE INDEX IF NOT EXISTS system_reliability_lunch_events_bucket_idx
  ON system_reliability_lunch_events(bucket DESC);

ALTER TABLE staff_lunch_offline_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE staff_lunch_offline_redemptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE system_reliability_lunch_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON staff_lunch_offline_grants, staff_lunch_offline_redemptions, system_reliability_lunch_events FROM PUBLIC;

DO $$
DECLARE
  r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON staff_lunch_offline_grants, staff_lunch_offline_redemptions, system_reliability_lunch_events FROM %I', r);
    END IF;
  END LOOP;
END $$;
