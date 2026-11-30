-- Additive operational diagnostics only. No attendance or business records are changed.
CREATE TABLE IF NOT EXISTS system_reliability_snapshot (
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
  checked_at timestamptz NOT NULL DEFAULT now(),
  report jsonb NOT NULL
);
CREATE TABLE IF NOT EXISTS system_reliability_incidents (
  incident_key text PRIMARY KEY CHECK(length(incident_key) BETWEEN 1 AND 160),
  category text NOT NULL,
  severity text NOT NULL CHECK(severity IN ('CRITICAL','HIGH','MEDIUM','INFORMATIONAL')),
  school_id uuid,
  description text NOT NULL,
  status text NOT NULL DEFAULT 'OPEN' CHECK(status IN ('OPEN','ACKNOWLEDGED','INVESTIGATING','RESOLVED')),
  first_seen timestamptz NOT NULL DEFAULT now(),
  last_seen timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  observations integer NOT NULL DEFAULT 1 CHECK(observations > 0),
  recurrence integer NOT NULL DEFAULT 0 CHECK(recurrence >= 0),
  history jsonb NOT NULL DEFAULT '[]'::jsonb
);
CREATE INDEX IF NOT EXISTS system_reliability_incidents_status_idx
 ON system_reliability_incidents(status,severity,last_seen DESC);
CREATE TABLE IF NOT EXISTS system_reliability_readiness (
  bucket timestamptz NOT NULL,
  school_id uuid NOT NULL REFERENCES schools(school_id) ON DELETE CASCADE,
  role text NOT NULL CHECK(role IN ('SCHOOL_ADMIN','DEPARTMENT_HEAD','PRINCIPAL','TEACHER','GATE_KEEPER','STUDENT','PARENT')),
  status text NOT NULL CHECK(status IN ('READY','INCOMPLETE','ASSETS_INCOMPLETE','SNAPSHOT_UNAVAILABLE','AUTHORIZATION_UNAVAILABLE')),
  reports integer NOT NULL DEFAULT 1 CHECK(reports > 0),
  PRIMARY KEY(bucket,school_id,role,status)
);
CREATE INDEX IF NOT EXISTS system_reliability_readiness_bucket_idx ON system_reliability_readiness(bucket);
CREATE INDEX IF NOT EXISTS offline_sync_receipts_received_idx ON offline_sync_receipts(received_at DESC);
ALTER TABLE system_reliability_snapshot ENABLE ROW LEVEL SECURITY;
ALTER TABLE system_reliability_incidents ENABLE ROW LEVEL SECURITY;
ALTER TABLE system_reliability_readiness ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON system_reliability_snapshot, system_reliability_incidents, system_reliability_readiness FROM PUBLIC;
DO $$
DECLARE r text;
BEGIN
 FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=r) THEN
   EXECUTE format('REVOKE ALL ON system_reliability_snapshot, system_reliability_incidents, system_reliability_readiness FROM %I',r);
  END IF;
 END LOOP;
END $$;
