CREATE TABLE platform_resource_budgets (
 revision integer PRIMARY KEY CHECK (revision > 0),
 settings jsonb NOT NULL CHECK (jsonb_typeof(settings)='object'),
 changed_by text NOT NULL,
 changed_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE platform_resource_budgets ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON platform_resource_budgets FROM PUBLIC;
DO $$
BEGIN
 IF EXISTS (SELECT FROM pg_roles WHERE rolname='anon') THEN
  REVOKE ALL ON platform_resource_budgets FROM anon;
 END IF;
 IF EXISTS (SELECT FROM pg_roles WHERE rolname='authenticated') THEN
  REVOKE ALL ON platform_resource_budgets FROM authenticated;
 END IF;
END $$;
