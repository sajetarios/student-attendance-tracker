-- Null state keeps existing student sessions valid until the account opts in.
ALTER TABLE public.student_accounts ADD COLUMN IF NOT EXISTS privileged_mfa jsonb;
ALTER TABLE public.student_sessions ADD COLUMN IF NOT EXISTS mfa_version uuid;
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

-- Staging already has the two nullable columns under an earlier migration name.
-- Fail closed if either existing column has drifted or a public role still has access.
DO $$
BEGIN
 IF EXISTS (
  SELECT 1 FROM (VALUES ('student_accounts','privileged_mfa','jsonb'),('student_sessions','mfa_version','uuid')) AS required(tbl,col,typ)
  WHERE NOT EXISTS (SELECT 1 FROM information_schema.columns c WHERE c.table_schema='public'
   AND c.table_name=required.tbl AND c.column_name=required.col AND c.data_type=required.typ
   AND c.column_default IS NULL AND c.is_nullable='YES')
  OR EXISTS (SELECT 1 FROM pg_roles r WHERE r.rolname IN ('anon','authenticated')
    AND has_table_privilege(r.oid,to_regclass('public.'||required.tbl),'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER'))
 ) THEN RAISE EXCEPTION 'Student authenticator schema or role permissions do not match the reviewed contract'; END IF;
END $$;
