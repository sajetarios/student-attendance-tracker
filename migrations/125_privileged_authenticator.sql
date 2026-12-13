-- Existing accounts and sessions retain their current password policy until enrollment.
ALTER TABLE public.school_users ADD COLUMN privileged_mfa jsonb;
ALTER TABLE public.platform_users ADD COLUMN privileged_mfa jsonb;
ALTER TABLE public.user_sessions ADD COLUMN mfa_version uuid;

-- Supabase client roles must never read authenticator state. The application
-- connects through its existing server-side database role.
REVOKE ALL ON public.school_users, public.platform_users, public.user_sessions FROM PUBLIC;
DO $$
DECLARE client_role text;
BEGIN
  FOREACH client_role IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname=client_role) THEN
      EXECUTE format('REVOKE ALL ON public.school_users, public.platform_users, public.user_sessions FROM %I',client_role);
    END IF;
  END LOOP;
END $$;
