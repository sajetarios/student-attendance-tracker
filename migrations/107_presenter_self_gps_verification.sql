-- Presenter self-attendance has a distinct verification path.
-- Preserve all existing DTR records and verification methods.
ALTER TABLE staff_attendance_events
  DROP CONSTRAINT IF EXISTS staff_attendance_events_verification_method_check;
ALTER TABLE staff_attendance_events
  ADD CONSTRAINT staff_attendance_events_verification_method_check
  CHECK (verification_method IS NULL OR verification_method IN
    ('GUARD_PHOTO','ROTATING_QR','MANUAL_REVIEW','LEGACY','PRESENTER_GPS'));
COMMENT ON COLUMN staff_attendance_events.verification_method IS
  'PRESENTER_GPS denotes an authorized presenter self-punch passing department GPS and DTR policy checks; browser GPS is not independent identity proof.';
