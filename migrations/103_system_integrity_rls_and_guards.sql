-- Migration 103: System integrity hardening — universal Supabase RLS & Data API
-- fail-closed grants across all public tables and sequences, plus OB/schedule
-- integrity support. Strictly additive and non-destructive.

DO $$
DECLARE
  tbl record;
  seq record;
BEGIN
  -- Enable Row Level Security on every base table in public so Supabase PostgREST
  -- fails closed if Data API is ever enabled. Express backend connects as the
  -- privileged database owner/service role and enforces tenant/role isolation.
  FOR tbl IN
    SELECT tablename
    FROM pg_tables
    WHERE schemaname = 'public'
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tbl.tablename);
  END LOOP;

  -- Revoke all direct privileges from Supabase Data API roles if present.
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    FOR tbl IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' LOOP
      EXECUTE format('REVOKE ALL ON TABLE public.%I FROM anon', tbl.tablename);
    END LOOP;
    FOR seq IN SELECT sequencename FROM pg_sequences WHERE schemaname = 'public' LOOP
      EXECUTE format('REVOKE ALL ON SEQUENCE public.%I FROM anon', seq.sequencename);
    END LOOP;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM anon;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM anon;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    FOR tbl IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' LOOP
      EXECUTE format('REVOKE ALL ON TABLE public.%I FROM authenticated', tbl.tablename);
    END LOOP;
    FOR seq IN SELECT sequencename FROM pg_sequences WHERE schemaname = 'public' LOOP
      EXECUTE format('REVOKE ALL ON SEQUENCE public.%I FROM authenticated', seq.sequencename);
    END LOOP;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM authenticated;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM authenticated;
  END IF;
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
