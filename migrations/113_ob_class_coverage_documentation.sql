-- Additive OB workflow support:
-- 1. Distinguish Department Head completion recommendation timestamp explicitly.
-- 2. Allow authorized documentation of elapsed class coverage and classes requiring
--    no coverage without creating misleading retroactive substitute assignments.

ALTER TABLE staff_official_business_requests
  ADD COLUMN IF NOT EXISTS completion_head_decided_at TIMESTAMPTZ;

COMMENT ON COLUMN staff_official_business_requests.completion_head_decided_at IS
  'Timestamp when the Department Head recorded a recommendation or return on an employee OB completion submission.';

ALTER TABLE staff_ob_class_coverage
  ADD COLUMN IF NOT EXISTS documentation_note TEXT,
  ADD COLUMN IF NOT EXISTS documented_by_user_id UUID,
  ADD COLUMN IF NOT EXISTS documented_at TIMESTAMPTZ;

DO $$
DECLARE
  con record;
BEGIN
  FOR con IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'staff_ob_class_coverage'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%NEEDS_COVERAGE%'
  LOOP
    EXECUTE format('ALTER TABLE staff_ob_class_coverage DROP CONSTRAINT %I', con.conname);
  END LOOP;

  ALTER TABLE staff_ob_class_coverage
    ADD CONSTRAINT staff_ob_class_coverage_status_check
    CHECK (status IN (
      'NEEDS_COVERAGE',
      'SUBSTITUTE_ASSIGNED',
      'RESCHEDULED',
      'CANCELLED',
      'ELAPSED_DOCUMENTED',
      'NO_COVERAGE_REQUIRED'
    ));

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'staff_ob_class_coverage'::regclass
      AND conname = 'staff_ob_class_coverage_doc_note_check'
  ) THEN
    ALTER TABLE staff_ob_class_coverage
      ADD CONSTRAINT staff_ob_class_coverage_doc_note_check
      CHECK (documentation_note IS NULL OR length(btrim(documentation_note)) BETWEEN 3 AND 500);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'staff_ob_class_coverage'::regclass
      AND conname = 'staff_ob_class_coverage_doc_required_check'
  ) THEN
    ALTER TABLE staff_ob_class_coverage
      ADD CONSTRAINT staff_ob_class_coverage_doc_required_check
      CHECK (
        status NOT IN ('ELAPSED_DOCUMENTED', 'NO_COVERAGE_REQUIRED')
        OR (documented_by_user_id IS NOT NULL AND documented_at IS NOT NULL AND documentation_note IS NOT NULL)
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'staff_ob_class_coverage'::regclass
      AND conname = 'staff_ob_class_coverage_documented_by_fkey'
  ) THEN
    ALTER TABLE staff_ob_class_coverage
      ADD CONSTRAINT staff_ob_class_coverage_documented_by_fkey
      FOREIGN KEY (school_id, documented_by_user_id)
      REFERENCES school_users (school_id, user_id)
      ON DELETE RESTRICT;
  END IF;
END $$;
