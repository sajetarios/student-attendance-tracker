ALTER TABLE schedule_day_adjustments ADD COLUMN IF NOT EXISTS coverage_ack_status TEXT CHECK (coverage_ack_status IN ('PENDING','ACCEPTED','DECLINED'));
ALTER TABLE schedule_day_adjustments ADD COLUMN IF NOT EXISTS coverage_responded_at TIMESTAMPTZ;
CREATE OR REPLACE FUNCTION attendigo_prepare_coverage_ack() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.adjustment_type='SUBSTITUTE' AND NEW.teacher_user_id IS NOT NULL
   AND (NEW.reason_type IN ('LEAVE','OFFICIAL_BUSINESS') OR (NEW.reason_type='OTHER' AND NEW.notes LIKE 'Emergency coverage%')) THEN
   IF TG_OP='INSERT' THEN
     NEW.coverage_ack_status:='PENDING'; NEW.coverage_responded_at:=NULL;
   ELSIF OLD.teacher_user_id IS DISTINCT FROM NEW.teacher_user_id OR OLD.adjustment_type IS DISTINCT FROM NEW.adjustment_type OR OLD.reason_type IS DISTINCT FROM NEW.reason_type THEN
     NEW.coverage_ack_status:='PENDING'; NEW.coverage_responded_at:=NULL;
   END IF;
 ELSE
   NEW.coverage_ack_status:=NULL; NEW.coverage_responded_at:=NULL;
 END IF;
 RETURN NEW;
END $$;
CREATE OR REPLACE FUNCTION attendigo_publish_coverage_ack() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE class_label TEXT;
BEGIN
 IF TG_OP='DELETE' THEN
   UPDATE user_notifications SET status='CANCELLED',updated_at=NOW() WHERE school_id=OLD.school_id AND request_type='CLASS_COVERAGE'
     AND request_id=OLD.adjustment_id AND recipient_id=OLD.teacher_user_id AND status IN ('AWAITING_ACCEPTANCE','ACCEPTED');
   RETURN OLD;
 END IF;
 IF TG_OP='UPDATE' THEN
   IF OLD.teacher_user_id IS DISTINCT FROM NEW.teacher_user_id OR NEW.coverage_ack_status IS NULL THEN
     UPDATE user_notifications SET status='CANCELLED',updated_at=NOW() WHERE school_id=OLD.school_id AND request_type='CLASS_COVERAGE'
       AND request_id=OLD.adjustment_id AND recipient_id=OLD.teacher_user_id AND status IN ('AWAITING_ACCEPTANCE','ACCEPTED');
   END IF;
   IF OLD.coverage_ack_status IS NOT DISTINCT FROM NEW.coverage_ack_status AND OLD.teacher_user_id IS NOT DISTINCT FROM NEW.teacher_user_id THEN RETURN NEW; END IF;
 END IF;
 IF NEW.coverage_ack_status='PENDING' THEN
   SELECT concat_ws(' · ',p.grade_level,p.section,p.period_name,to_char(COALESCE(NEW.start_time,p.start_time),'HH24:MI')||'–'||to_char(COALESCE(NEW.end_time,p.end_time),'HH24:MI'))
     INTO class_label FROM class_periods p WHERE p.school_id=NEW.school_id AND p.period_id=NEW.period_id;
   INSERT INTO user_notifications(school_id,recipient_kind,recipient_id,event_key,category,title,body,request_type,request_id,status,action_url)
   VALUES(NEW.school_id,'SCHOOL_USER',NEW.teacher_user_id,'coverage-ack:'||NEW.adjustment_id::text||':'||NEW.teacher_user_id::text,
     'APPROVAL','Please acknowledge your class coverage',COALESCE(class_label,'Class')||' on '||NEW.school_date::text||'. Accept or decline this coverage assignment.',
     'CLASS_COVERAGE',NEW.adjustment_id,'AWAITING_ACCEPTANCE','/portal.html')
   ON CONFLICT(recipient_kind,recipient_id,event_key) DO UPDATE SET status='AWAITING_ACCEPTANCE',body=EXCLUDED.body,read_at=NULL,updated_at=NOW();
 ELSIF NEW.coverage_ack_status IN ('ACCEPTED','DECLINED') THEN
   UPDATE user_notifications SET status=NEW.coverage_ack_status,read_at=COALESCE(read_at,NOW()),updated_at=NOW()
     WHERE school_id=NEW.school_id AND request_type='CLASS_COVERAGE' AND request_id=NEW.adjustment_id AND recipient_id=NEW.teacher_user_id;
 END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS coverage_ack_prepare ON schedule_day_adjustments;
CREATE TRIGGER coverage_ack_prepare BEFORE INSERT OR UPDATE ON schedule_day_adjustments FOR EACH ROW EXECUTE FUNCTION attendigo_prepare_coverage_ack();
DROP TRIGGER IF EXISTS coverage_ack_publish ON schedule_day_adjustments;
CREATE TRIGGER coverage_ack_publish AFTER INSERT OR UPDATE OR DELETE ON schedule_day_adjustments FOR EACH ROW EXECUTE FUNCTION attendigo_publish_coverage_ack();
-- Backfill only upcoming request-linked assignments; preserve historical attendance.
UPDATE schedule_day_adjustments a SET coverage_ack_status='PENDING' FROM class_periods p
WHERE p.school_id=a.school_id AND p.period_id=a.period_id AND a.adjustment_type='SUBSTITUTE' AND a.teacher_user_id IS NOT NULL
 AND a.reason_type IN ('LEAVE','OFFICIAL_BUSINESS') AND a.coverage_ack_status IS NULL
 AND (a.school_date+COALESCE(a.start_time,p.start_time)) AT TIME ZONE 'Asia/Manila'>NOW();
