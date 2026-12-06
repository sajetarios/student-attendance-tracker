-- Migration 122: Comprehensive refinement — offline ECR draft sync receipts,
-- multi-day mid-day suspension cutoff correction, academic reconciliation index,
-- and fail-closed RLS/privilege reaffirmation. Strictly additive and idempotent.

-- 1. Extend offline_sync_receipts.operation_type to include JHS_ECR_ACTIVITY
--    through the existing unified offline receipt ledger (never a parallel store).
DO $$
DECLARE
  rec record;
BEGIN
  FOR rec IN
    SELECT c.conname
    FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
    JOIN pg_namespace n ON n.oid = t.relnamespace
    WHERE n.nspname = 'public'
      AND t.relname = 'offline_sync_receipts'
      AND c.contype = 'c'
      AND pg_get_constraintdef(c.oid) ILIKE '%operation_type%'
  LOOP
    EXECUTE format('ALTER TABLE public.offline_sync_receipts DROP CONSTRAINT %I', rec.conname);
  END LOOP;

  ALTER TABLE public.offline_sync_receipts
    ADD CONSTRAINT offline_sync_receipts_operation_type_check
    CHECK (operation_type IN (
      'QR_SCAN',
      'MANUAL_MARKS',
      'REGISTER_SIGNOFF',
      'GATE_OBSERVATION',
      'STUDENT_OFFLINE_QR',
      'LUNCH_OFFLINE_QR',
      'JHS_ECR_ACTIVITY'
    )) NOT VALID;
END $$;

-- 2. Fix multi-day mid-day suspension cutoffs: suspension_start applies ONLY on
--    effective_date (subsequent days in a multi-day suspension are suspended from
--    start of day until resumed_at_time on resumed_on, if any).
CREATE OR REPLACE FUNCTION personnel_suspension(p_school uuid, p_employee uuid, p_date date)
 RETURNS TABLE(cutoff time, resumption time, arrangement text, title text) LANGUAGE sql STABLE AS $$
 SELECT CASE WHEN p_date = m.effective_date THEN m.suspension_start END,
        CASE WHEN p_date = m.resumed_on THEN m.resumed_at_time END,
        m.work_arrangement,
        m.title
 FROM school_memoranda m
 WHERE m.school_id = p_school
   AND m.suspension_scope IN ('PERSONNEL', 'COMBINED')
   AND p_date >= m.effective_date
   AND (m.end_date IS NULL OR p_date <= m.end_date)
   AND (m.resumed_on IS NULL OR p_date < m.resumed_on OR (p_date = m.resumed_on AND m.resumed_at_time IS NOT NULL))
   AND (m.archived_at IS NULL OR p_date < (m.archived_at AT TIME ZONE 'Asia/Manila')::date)
   AND NOT (p_employee = ANY(m.essential_ids))
 ORDER BY (CASE WHEN p_date = m.effective_date THEN m.suspension_start END) NULLS FIRST, m.published_at
 LIMIT 1
$$;

CREATE OR REPLACE FUNCTION learner_suspension_days(p_school uuid, first_day date, last_day date)
 RETURNS TABLE(calendar_date date, title text, suspension_time time, resumption_time time) LANGUAGE sql STABLE AS $$
 SELECT d::date,
        m.title,
        CASE WHEN d::date = m.effective_date THEN m.suspension_start END,
        CASE WHEN d::date = m.resumed_on THEN m.resumed_at_time END
 FROM school_memoranda m
 CROSS JOIN LATERAL generate_series(
   GREATEST(first_day, m.effective_date),
   LEAST(last_day, m.resumed_on - CASE WHEN m.resumed_at_time IS NULL THEN 1 ELSE 0 END),
   interval '1 day'
 ) d
 WHERE m.school_id = p_school
   AND m.suspension_scope IN ('LEARNERS', 'COMBINED')
   AND m.end_date IS NULL
   AND m.archived_at IS NULL
   AND NOT EXISTS (
     SELECT 1 FROM school_calendar_exceptions e
     WHERE e.school_id = m.school_id AND e.calendar_date = d::date
   )
$$;

-- 3. Performance indexes for academic subject reconciliation, ECR/SF9, and parent history lookups.
CREATE INDEX IF NOT EXISTS school_subjects_dept_norm_name_idx
  ON school_subjects (school_id, department_id, lower(btrim(subject_name)));

CREATE INDEX IF NOT EXISTS jhs_class_records_section_term_idx
  ON jhs_class_records (school_id, year_id, grade, section, term);

CREATE INDEX IF NOT EXISTS audit_logs_subject_renamed_idx
  ON audit_logs (school_id, entity_id)
  WHERE entity_type = 'school_subject' AND action = 'SUBJECT_RENAMED';

CREATE INDEX IF NOT EXISTS sf9_parent_reports_school_student_idx
  ON sf9_parent_reports (school_id, student_id);

-- 4. Reaffirm fail-closed RLS and Data API privilege revocation on academic and receipt tables.
DO $$
DECLARE
  tbl text;
  r text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'jhs_class_records',
    'jhs_grading_rules',
    'sf9_adviser_comments',
    'sf9_attendance_months',
    'sf9_parent_reports',
    'sf9_parent_receipts',
    'offline_sync_receipts'
  ] LOOP
    BEGIN
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tbl);
    EXCEPTION WHEN undefined_table OR insufficient_privilege THEN
      NULL;
    END;
    FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
        BEGIN
          EXECUTE format('REVOKE ALL ON TABLE public.%I FROM %I', tbl, r);
        EXCEPTION WHEN undefined_table OR insufficient_privilege THEN
          NULL;
        END;
      END IF;
    END LOOP;
  END LOOP;
END $$;
