-- Operational counters only. No request bodies, user identifiers or tokens.
CREATE TABLE platform_usage_samples (
  sample_id uuid PRIMARY KEY,
  started_at timestamptz NOT NULL,
  ended_at timestamptz NOT NULL CHECK (ended_at >= started_at),
  sent_bytes bigint NOT NULL CHECK (sent_bytes >= 0),
  received_db_bytes bigint NOT NULL CHECK (received_db_bytes >= 0),
  school_bytes jsonb NOT NULL CHECK (jsonb_typeof(school_bytes) = 'object')
);
CREATE INDEX platform_usage_samples_time ON platform_usage_samples(ended_at);

-- UTC hour ending at hour_end. A missing service observation is unknown.
CREATE TABLE platform_render_hours (
  hour_end timestamptz PRIMARY KEY CHECK (date_trunc('hour',hour_end) = hour_end),
  production_mb double precision CHECK (production_mb >= 0 AND production_mb < 1e12),
  staging_mb double precision CHECK (staging_mb >= 0 AND staging_mb < 1e12),
  preview_mb double precision CHECK (preview_mb >= 0 AND preview_mb < 1e12),
  CHECK (num_nonnulls(production_mb,staging_mb,preview_mb) > 0)
);
ALTER TABLE platform_usage_samples ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_render_hours ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON platform_usage_samples,platform_render_hours FROM PUBLIC;
DO $$
DECLARE r text;
BEGIN
 FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=r) THEN
   EXECUTE format('REVOKE ALL ON platform_usage_samples,platform_render_hours FROM %I',r);
  END IF;
 END LOOP;
END $$;
