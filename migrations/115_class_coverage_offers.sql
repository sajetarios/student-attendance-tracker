-- Durable teacher responses to approved OB and leave class coverage offers.
-- No historical assignments are backfilled as accepted.
CREATE TABLE class_coverage_offers (
 offer_id UUID PRIMARY KEY,
 school_id UUID NOT NULL REFERENCES schools(school_id) ON DELETE CASCADE,
 source TEXT NOT NULL CHECK(source IN ('OB','LEAVE')),
 request_id UUID NOT NULL,
 coverage_id UUID,
 period_id UUID NOT NULL,
 class_date DATE NOT NULL,
 start_time TIME NOT NULL,
 end_time TIME NOT NULL CHECK(end_time>start_time),
 original_user_id UUID NOT NULL,
 substitute_user_id UUID NOT NULL,
 assigned_by_user_id UUID NOT NULL,
 status TEXT NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING','ACCEPTED','DECLINED','EXPIRED','CANCELLED','UNAVAILABLE')),
 created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
 responded_at TIMESTAMPTZ,
 CHECK((source='OB')=(coverage_id IS NOT NULL)),
 CHECK(original_user_id<>substitute_user_id),
 FOREIGN KEY(school_id,period_id) REFERENCES class_periods(school_id,period_id) ON DELETE CASCADE,
 FOREIGN KEY(school_id,original_user_id) REFERENCES school_users(school_id,user_id) ON DELETE CASCADE,
 FOREIGN KEY(school_id,substitute_user_id) REFERENCES school_users(school_id,user_id) ON DELETE CASCADE,
 FOREIGN KEY(school_id,assigned_by_user_id) REFERENCES school_users(school_id,user_id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX class_coverage_offer_one_pending ON class_coverage_offers(school_id,period_id,class_date) WHERE status='PENDING';
CREATE INDEX class_coverage_offer_teacher ON class_coverage_offers(school_id,substitute_user_id,status,class_date);
CREATE INDEX class_coverage_offer_head ON class_coverage_offers(school_id,assigned_by_user_id,status,class_date);
ALTER TABLE class_coverage_offers ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='anon') THEN REVOKE ALL ON class_coverage_offers FROM anon; END IF;
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN REVOKE ALL ON class_coverage_offers FROM authenticated; END IF;
END $$;
-- Allow already-accepted OB and Leave offers to activate schedule_day_adjustments as ACCEPTED
-- without re-emitting a duplicate CLASS_COVERAGE pending notification from migration 114.
CREATE OR REPLACE FUNCTION attendigo_prepare_coverage_ack() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.adjustment_type='SUBSTITUTE' AND NEW.teacher_user_id IS NOT NULL
   AND (NEW.reason_type IN ('LEAVE','OFFICIAL_BUSINESS') OR (NEW.reason_type='OTHER' AND NEW.notes LIKE 'Emergency coverage%')) THEN
   IF TG_OP='INSERT' THEN
     IF NEW.reason_type IN ('LEAVE','OFFICIAL_BUSINESS') AND NEW.coverage_ack_status='ACCEPTED' THEN
       NEW.coverage_ack_status:='ACCEPTED';
       NEW.coverage_responded_at:=COALESCE(NEW.coverage_responded_at,NOW());
     ELSE
       NEW.coverage_ack_status:='PENDING';
       NEW.coverage_responded_at:=NULL;
     END IF;
   ELSIF OLD.teacher_user_id IS DISTINCT FROM NEW.teacher_user_id OR OLD.adjustment_type IS DISTINCT FROM NEW.adjustment_type OR OLD.reason_type IS DISTINCT FROM NEW.reason_type THEN
     IF NEW.reason_type IN ('LEAVE','OFFICIAL_BUSINESS') AND NEW.coverage_ack_status='ACCEPTED' THEN
       NEW.coverage_ack_status:='ACCEPTED';
       NEW.coverage_responded_at:=COALESCE(NEW.coverage_responded_at,NOW());
     ELSE
       NEW.coverage_ack_status:='PENDING';
       NEW.coverage_responded_at:=NULL;
     END IF;
   END IF;
 ELSE
   NEW.coverage_ack_status:=NULL; NEW.coverage_responded_at:=NULL;
 END IF;
 RETURN NEW;
END $$;
