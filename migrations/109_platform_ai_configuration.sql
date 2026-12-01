BEGIN;
CREATE TABLE platform_ai_configuration (
  singleton boolean PRIMARY KEY DEFAULT TRUE CHECK(singleton),
  version integer NOT NULL DEFAULT 0,
  settings jsonb NOT NULL DEFAULT '{"enabled":true,"primary":null,"fallback":null,"monthlyLimit":500}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO platform_ai_configuration(singleton) VALUES(TRUE);
CREATE TABLE platform_ai_usage (
  month_start date PRIMARY KEY,
  attempts integer NOT NULL CHECK(attempts>=0)
);
CREATE TABLE platform_ai_events (
  event_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now(),
  action text NOT NULL CHECK(action IN ('configuration','test','generation')),
  provider text NOT NULL DEFAULT '',
  model text NOT NULL DEFAULT '',
  outcome text NOT NULL CHECK(outcome IN ('saved','success','failure','pending')),
  actor_user_id uuid,
  input_tokens integer,
  output_tokens integer
);
CREATE INDEX platform_ai_events_recent ON platform_ai_events(created_at DESC);
ALTER TABLE platform_ai_configuration ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_ai_usage ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_ai_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON platform_ai_configuration,platform_ai_usage,platform_ai_events FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN
    REVOKE ALL ON platform_ai_configuration,platform_ai_usage,platform_ai_events FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN
    REVOKE ALL ON platform_ai_configuration,platform_ai_usage,platform_ai_events FROM authenticated;
  END IF;
END $$;
COMMIT;
