-- Phase 1 Security, Audit Immutability, RA 10173 Privacy Compliance,
-- PostgreSQL Function search_path Hardening, Tenant RLS Policies, and Indexes.
-- Additive and idempotent: never modifies historical rows or applied migrations.

ALTER TABLE public.user_sessions
  ADD COLUMN IF NOT EXISTS session_version INTEGER;

ALTER TABLE public.device_api_credentials
  ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;

-- Pin deterministic search_path on all remaining user-defined public functions.
ALTER FUNCTION public.attendigo_notify(uuid, text, uuid, text, text, text, text, text, uuid, text, text, boolean)
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public.attendigo_request_notification_trigger()
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public.attendigo_school_notification_trigger()
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public.enforce_school_grade_offering()
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public.guard_school_section_identity()
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public.log_manual_attendance_change()
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public.prevent_closed_school_year_records()
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public.protect_school_year_existing_dates()
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public.protect_student_special_program_year()
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public.protect_teacher_adviser_designation()
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public.protect_teacher_subject_designation()
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public.queue_attendance_sms()
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public.school_offers_grade(uuid, text)
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public.school_section_identity_key(text)
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public.staff_attendance_reject_audit_mutation()
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public.validate_class_adviser_assignment()
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public.validate_school_year_record_dates()
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public.validate_school_year_status_transition()
  SET search_path = pg_catalog, public, pg_temp;

-- Make public.audit_logs append-only during normal operations while preserving
-- verified Super Admin school deletion backed by platform_school_deletion_backup_rows.
CREATE OR REPLACE FUNCTION public.audit_logs_reject_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE'
     AND OLD.school_id IS NOT NULL
     AND public.platform_school_deletion_row_is_archived(
       OLD.school_id, TG_TABLE_NAME, to_jsonb(OLD)
     ) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'Audit log history is append-only';
END;
$$;

DROP TRIGGER IF EXISTS trg_audit_logs_append_only ON public.audit_logs;
CREATE TRIGGER trg_audit_logs_append_only
  BEFORE UPDATE OR DELETE ON public.audit_logs
  FOR EACH ROW
  EXECUTE FUNCTION public.audit_logs_reject_mutation();

-- RA 10173 consent tracking (parent registration, student/guardian consent notices).
CREATE TABLE IF NOT EXISTS public.privacy_consents (
  consent_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id UUID NOT NULL REFERENCES public.schools(school_id) ON DELETE CASCADE,
  subject_type TEXT NOT NULL CHECK (subject_type IN ('PARENT', 'STUDENT', 'STAFF')),
  subject_id TEXT NOT NULL,
  consent_purpose TEXT NOT NULL,
  policy_version TEXT NOT NULL,
  consented_by_name TEXT,
  consented_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  withdrawn_at TIMESTAMPTZ,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb
);

CREATE INDEX IF NOT EXISTS idx_privacy_consents_school_subject
  ON public.privacy_consents (school_id, subject_type, subject_id, consented_at DESC);

-- RA 10173 / NPC Circular 16-03 72-hour personal data breach register (Super Admin).
CREATE TABLE IF NOT EXISTS public.security_breach_incidents (
  incident_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id UUID REFERENCES public.schools(school_id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  severity TEXT NOT NULL CHECK (severity IN ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL')),
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'CONTAINED', 'NPC_NOTIFIED', 'SUBJECTS_NOTIFIED', 'CLOSED')),
  discovered_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  npc_notification_deadline TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '72 hours'),
  npc_notified_at TIMESTAMPTZ,
  subjects_notified_at TIMESTAMPTZ,
  affected_data_categories JSONB NOT NULL DEFAULT '[]'::jsonb,
  estimated_affected_subjects INTEGER NOT NULL DEFAULT 0 CHECK (estimated_affected_subjects >= 0),
  summary TEXT NOT NULL,
  containment_actions TEXT,
  reported_by_user_id UUID REFERENCES public.platform_users(user_id) ON DELETE SET NULL,
  updated_by_user_id UUID REFERENCES public.platform_users(user_id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_security_breach_incidents_status
  ON public.security_breach_incidents (status, discovered_at DESC);

ALTER TABLE public.privacy_consents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.security_breach_incidents ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE public.privacy_consents, public.security_breach_incidents FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE public.privacy_consents, public.security_breach_incidents FROM authenticated;
  END IF;
END;
$$;

-- Fail-closed tenant isolation RLS policies on every public base table with school_id.
-- Owner/superuser connections remain unaffected unless SET ROLE is used; scoped
-- database roles and PostgREST roles require matching app.current_school_id or explicit app.platform_bypass='true'.
DO $$
DECLARE
  rec RECORD;
BEGIN
  FOR rec IN
    SELECT t.tablename
    FROM pg_tables t
    JOIN information_schema.columns c
      ON c.table_schema = t.schemaname
     AND c.table_name = t.tablename
     AND c.column_name = 'school_id'
    WHERE t.schemaname = 'public'
      AND t.rowsecurity = TRUE
      AND NOT EXISTS (
        SELECT 1 FROM pg_policies p
        WHERE p.schemaname = 'public'
          AND p.tablename = t.tablename
          AND p.policyname = 'attendigo_tenant_isolation'
      )
  LOOP
    EXECUTE format(
      'CREATE POLICY attendigo_tenant_isolation ON public.%I FOR ALL USING (current_setting(''app.platform_bypass'', true) = ''true'' OR (NULLIF(current_setting(''app.current_school_id'', true), '''') IS NOT NULL AND school_id::text = current_setting(''app.current_school_id'', true))) WITH CHECK (current_setting(''app.platform_bypass'', true) = ''true'' OR (NULLIF(current_setting(''app.current_school_id'', true), '''') IS NOT NULL AND school_id::text = current_setting(''app.current_school_id'', true)))',
      rec.tablename
    );
  END LOOP;
END;
$$;

-- Composite operational & security indexes.
CREATE INDEX IF NOT EXISTS idx_attendance_events_school_recorder_date
  ON public.attendance_events (school_id, recorded_by_user_id, school_date)
  WHERE recorded_by_user_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_staff_attendance_events_school_date_kind_status
  ON public.staff_attendance_events (school_id, school_date, event_kind, verification_status);

CREATE INDEX IF NOT EXISTS idx_audit_logs_school_entity
  ON public.audit_logs (school_id, entity_type, entity_id);

CREATE INDEX IF NOT EXISTS idx_audit_logs_school_action_created
  ON public.audit_logs (school_id, action, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_sms_outbox_status_next_attempt
  ON public.sms_outbox (status, next_attempt_at);

CREATE INDEX IF NOT EXISTS idx_user_sessions_expires_at
  ON public.user_sessions (expires_at);

CREATE INDEX IF NOT EXISTS idx_student_sessions_expires_at
  ON public.student_sessions (expires_at);
