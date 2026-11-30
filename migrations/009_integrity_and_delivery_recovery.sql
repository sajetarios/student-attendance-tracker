-- Additive delivery recovery and attendance-history protection.
-- No records are deleted or rewritten. Invalid pre-existing data stops this
-- migration, and the runner rolls the complete migration back for investigation.

UPDATE students SET qr_token=gen_random_uuid() WHERE qr_token IS NULL;

ALTER TABLE sms_outbox
  ADD COLUMN claimed_at TIMESTAMPTZ,
  ADD COLUMN lease_token UUID,
  ADD COLUMN next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
CREATE INDEX sms_outbox_ready_idx ON sms_outbox(next_attempt_at, created_at)
  WHERE status='PENDING';
CREATE INDEX sms_outbox_lease_idx ON sms_outbox(claimed_at)
  WHERE status='SENDING';

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM attendance_events e
    LEFT JOIN attendance_events original ON original.event_id=e.duplicate_of
    WHERE e.sync_status NOT IN ('ACCEPTED','DUPLICATE')
       OR (e.sync_status='ACCEPTED' AND e.duplicate_of IS NOT NULL)
       OR (e.sync_status='DUPLICATE' AND
          (e.duplicate_of IS NULL OR e.duplicate_of=e.event_id OR original.school_id IS DISTINCT FROM e.school_id))
  ) THEN
    RAISE EXCEPTION 'Attendance integrity check failed. Review event statuses and duplicate references; no records have been removed.';
  END IF;
END $$;

ALTER TABLE attendance_events ADD CONSTRAINT attendance_events_school_event_uk UNIQUE (school_id,event_id);
ALTER TABLE attendance_events ADD CONSTRAINT attendance_events_duplicate_school_fk
  FOREIGN KEY (school_id,duplicate_of) REFERENCES attendance_events(school_id,event_id);
-- Supports both the original event-id reference and the tenant-safe reference.
-- Without it, a bulk parent deletion checks the entire history for every row.
CREATE INDEX attendance_events_duplicate_reference_idx
  ON attendance_events(duplicate_of,school_id) WHERE duplicate_of IS NOT NULL;
ALTER TABLE attendance_events ADD CONSTRAINT attendance_events_status_duplicate_check CHECK (
  (sync_status='ACCEPTED' AND duplicate_of IS NULL)
  OR (sync_status='DUPLICATE' AND duplicate_of IS NOT NULL AND duplicate_of<>event_id)
);

-- An administrator may deactivate a learner/teacher. Deleting that identity
-- must never silently cascade into erasing historical attendance.
ALTER TABLE attendance_events DROP CONSTRAINT attendance_events_student_fk;
ALTER TABLE attendance_events ADD CONSTRAINT attendance_events_student_fk
  FOREIGN KEY (school_id,student_id) REFERENCES students(school_id,student_id) ON DELETE RESTRICT;
ALTER TABLE teacher_gate_events DROP CONSTRAINT teacher_gate_event_teacher_fk;
ALTER TABLE teacher_gate_events ADD CONSTRAINT teacher_gate_event_teacher_fk
  FOREIGN KEY (school_id,teacher_user_id) REFERENCES school_users(school_id,user_id) ON DELETE RESTRICT;

-- The direct school -> attendance cascade otherwise bypasses the learner FK
-- protection. Check before *any* cascading delete can erase historical rows.
CREATE FUNCTION protect_school_attendance_history() RETURNS TRIGGER AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM attendance_events WHERE school_id=OLD.school_id)
     OR EXISTS (SELECT 1 FROM teacher_gate_events WHERE school_id=OLD.school_id)
     OR EXISTS (SELECT 1 FROM sf2_daily_overrides WHERE school_id=OLD.school_id)
     OR EXISTS (SELECT 1 FROM sf2_submissions WHERE school_id=OLD.school_id) THEN
    RAISE EXCEPTION 'This school has attendance or report history. Deactivate the school instead of deleting it.'
      USING ERRCODE='23503';
  END IF;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER schools_protect_attendance_history
  BEFORE DELETE ON schools FOR EACH ROW EXECUTE FUNCTION protect_school_attendance_history();

COMMENT ON COLUMN sms_outbox.lease_token IS 'Exclusive worker claim; completion updates must match this token.';
COMMENT ON COLUMN sms_outbox.claimed_at IS 'Last claim timestamp, used to recover a worker interrupted before completion.';
