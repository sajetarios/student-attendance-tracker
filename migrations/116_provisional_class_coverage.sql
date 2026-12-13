-- Provisional class coverage acknowledgment before official OB/Leave approval.
-- Backward-compatible and non-destructive; preserves all historical assignments and responses.
DO $$
DECLARE
  con record;
BEGIN
  -- 1. Allow PROVISIONAL_ACCEPTED status on class_coverage_offers.
  FOR con IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'class_coverage_offers'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%PENDING%'
      AND pg_get_constraintdef(oid) LIKE '%UNAVAILABLE%'
  LOOP
    EXECUTE format('ALTER TABLE class_coverage_offers DROP CONSTRAINT %I', con.conname);
  END LOOP;

  ALTER TABLE class_coverage_offers
    ADD CONSTRAINT class_coverage_offers_status_check
    CHECK (status IN ('PENDING','PROVISIONAL_ACCEPTED','ACCEPTED','DECLINED','EXPIRED','CANCELLED','UNAVAILABLE'));

  -- 2. Allow OB provisional offers before staff_ob_class_coverage rows exist (coverage_id IS NULL until approved).
  -- LEAVE offers must still never carry a coverage_id.
  FOR con IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'class_coverage_offers'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%coverage_id%'
  LOOP
    EXECUTE format('ALTER TABLE class_coverage_offers DROP CONSTRAINT %I', con.conname);
  END LOOP;

  ALTER TABLE class_coverage_offers
    ADD CONSTRAINT class_coverage_offers_source_coverage_check
    CHECK (source = 'OB' OR coverage_id IS NULL);
END $$;

ALTER TABLE class_coverage_offers
  ADD COLUMN IF NOT EXISTS activated_at TIMESTAMPTZ;

-- Enforce at most one active (awaiting response or provisionally accepted) offer per class period/date.
DROP INDEX IF EXISTS class_coverage_offer_one_pending;
CREATE UNIQUE INDEX class_coverage_offer_one_pending
  ON class_coverage_offers(school_id, period_id, class_date)
  WHERE status IN ('PENDING','PROVISIONAL_ACCEPTED');

-- Fast overlap reservation lookup for substitutes with pending or provisionally accepted offers.
CREATE INDEX IF NOT EXISTS class_coverage_offer_reserved_teacher
  ON class_coverage_offers(school_id, substitute_user_id, class_date, start_time, end_time)
  WHERE status IN ('PENDING','PROVISIONAL_ACCEPTED');

-- Fast lookup of offers by parent OB/Leave request.
CREATE INDEX IF NOT EXISTS class_coverage_offer_request
  ON class_coverage_offers(school_id, source, request_id, class_date, start_time);
