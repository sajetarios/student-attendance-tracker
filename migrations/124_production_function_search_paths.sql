-- Pin search paths of the 16 reviewed application functions. Preserve invoker rights,
-- definitions, triggers, existing privileges and records. pg_temp is explicitly last.
ALTER FUNCTION public.attendigo_location_notification_trigger() SET search_path TO pg_catalog, public, pg_temp;
ALTER FUNCTION public.attendigo_location_notify(uuid, uuid, jsonb) SET search_path TO pg_catalog, public, pg_temp;
ALTER FUNCTION public.attendigo_lunch_redemption_notify() SET search_path TO pg_catalog, public, pg_temp;
ALTER FUNCTION public.attendigo_lunch_review_notify() SET search_path TO pg_catalog, public, pg_temp;
ALTER FUNCTION public.attendigo_lunch_review_pending(uuid, uuid) SET search_path TO pg_catalog, public, pg_temp;
ALTER FUNCTION public.attendigo_missing_scan_notification_trigger() SET search_path TO pg_catalog, public, pg_temp;
ALTER FUNCTION public.attendigo_missing_scan_pending(uuid, uuid, boolean) SET search_path TO pg_catalog, public, pg_temp;
ALTER FUNCTION public.attendigo_ob_notification_trigger() SET search_path TO pg_catalog, public, pg_temp;
ALTER FUNCTION public.attendigo_parent_subject_finalized_notice() SET search_path TO pg_catalog, public, pg_temp;
ALTER FUNCTION public.attendigo_prepare_coverage_ack() SET search_path TO pg_catalog, public, pg_temp;
ALTER FUNCTION public.attendigo_publish_coverage_ack() SET search_path TO pg_catalog, public, pg_temp;
ALTER FUNCTION public.attendigo_queue_subject_push() SET search_path TO pg_catalog, public, pg_temp;
ALTER FUNCTION public.attendigo_revoke_lunch_on_staff_change() SET search_path TO pg_catalog, public, pg_temp;
ALTER FUNCTION public.learner_suspension_days(uuid, date, date) SET search_path TO pg_catalog, public, pg_temp;
ALTER FUNCTION public.personnel_suspension(uuid, uuid, date) SET search_path TO pg_catalog, public, pg_temp;
ALTER FUNCTION public.suspension_overlaps(time without time zone, time without time zone, time without time zone, time without time zone) SET search_path TO pg_catalog, public, pg_temp;
