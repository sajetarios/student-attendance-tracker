-- Migration 103: System integrity hardening — universal Supabase RLS & Data API
-- fail-closed grants across all public tables and sequences, plus OB/schedule
-- integrity support. Strictly additive and non-destructive.

DO $$
DECLARE
  tbl record;
  seq record;
  r text;
BEGIN
  -- Enable Row Level Security on every base table in public so Supabase PostgREST
  -- fails closed if Data API is ever enabled. The Express backend connects as the
  -- privileged database owner/service role and enforces tenant/role isolation.
  -- Each statement is isolated: a table this role does not own is reported and
  -- skipped instead of aborting the whole migration (and the deployment).
  FOR tbl IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' LOOP
    BEGIN
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tbl.tablename);
    EXCEPTION WHEN insufficient_privilege THEN
      RAISE NOTICE 'Skipped RLS on public.% (not owned by current role)', tbl.tablename;
    END;
  END LOOP;

  -- Revoke all direct privileges from Supabase Data API roles if present.
  FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      FOR tbl IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' LOOP
        BEGIN
          EXECUTE format('REVOKE ALL ON TABLE public.%I FROM %I', tbl.tablename, r);
        EXCEPTION WHEN insufficient_privilege THEN
          RAISE NOTICE 'Skipped REVOKE on public.% (not owned by current role)', tbl.tablename;
        END;
      END LOOP;
      FOR seq IN SELECT sequencename FROM pg_sequences WHERE schemaname = 'public' LOOP
        BEGIN
          EXECUTE format('REVOKE ALL ON SEQUENCE public.%I FROM %I', seq.sequencename, r);
        EXCEPTION WHEN insufficient_privilege THEN
          RAISE NOTICE 'Skipped REVOKE on sequence public.%', seq.sequencename;
        END;
      END LOOP;
      BEGIN
        EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM %I', r);
        EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM %I', r);
      EXCEPTION WHEN insufficient_privilege THEN
        RAISE NOTICE 'Skipped default-privilege revoke for %', r;
      END;
    END IF;
  END LOOP;
END $$;

-- Allow 'OFFICIAL_BUSINESS' as an explicit schedule_day_adjustments reason_type
-- while preserving all existing reason_type values.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'schedule_day_adjustments'::regclass
      AND conname = 'schedule_day_adjustments_reason_type_check'
  ) THEN
    ALTER TABLE schedule_day_adjustments DROP CONSTRAINT schedule_day_adjustments_reason_type_check;
  END IF;
  ALTER TABLE schedule_day_adjustments
    ADD CONSTRAINT schedule_day_adjustments_reason_type_check
    CHECK (reason_type IN ('SEMINAR','TRAINING','EXAMINATION','SPECIAL_ACTIVITY','LEAVE','OFFICIAL_BUSINESS','OTHER'));
EXCEPTION WHEN undefined_table THEN
  NULL;
END $$;

-- Memorandum revocation is audited; allow the REVOKED action alongside the originals.
ALTER TABLE school_memo_audit DROP CONSTRAINT IF EXISTS school_memo_audit_action_check;
ALTER TABLE school_memo_audit ADD CONSTRAINT school_memo_audit_action_check
  CHECK (action IN ('PUBLISHED','ARCHIVED','REVOKED'));
