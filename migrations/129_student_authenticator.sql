-- Null state keeps existing student sessions valid until the account opts in.
ALTER TABLE public.student_accounts ADD COLUMN privileged_mfa jsonb;
ALTER TABLE public.student_sessions ADD COLUMN mfa_version uuid;
REVOKE ALL ON public.student_accounts, public.student_sessions FROM PUBLIC;
DO $$
DECLARE client_role text;
BEGIN
  FOREACH client_role IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname=client_role) THEN
      EXECUTE format('REVOKE ALL ON public.student_accounts, public.student_sessions FROM %I', client_role);
    END IF;
  END LOOP;
END $$;
