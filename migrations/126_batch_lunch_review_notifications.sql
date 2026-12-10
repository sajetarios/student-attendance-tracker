-- Use the inserted redemption set to identify pending reviews in one query.
-- Keep the existing per-event notification policy and transaction.
CREATE OR REPLACE FUNCTION public.attendigo_lunch_redemption_notify()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  PERFORM public.attendigo_lunch_review_pending(redeemed.school_id, redeemed.event_id)
  FROM lunch_redemptions AS redeemed
  JOIN public.staff_attendance_events AS event
    ON event.school_id = redeemed.school_id AND event.event_id = redeemed.event_id
  WHERE event.verification_status = 'PENDING_VERIFICATION'
  ORDER BY redeemed.school_id, redeemed.event_id;
  RETURN NULL;
END;
$$;

DROP TRIGGER lunch_redemption_notification ON public.staff_attendance_challenge_redemptions;
CREATE TRIGGER lunch_redemption_notification
  AFTER INSERT ON public.staff_attendance_challenge_redemptions
  REFERENCING NEW TABLE AS lunch_redemptions
  FOR EACH STATEMENT EXECUTE FUNCTION public.attendigo_lunch_redemption_notify();
