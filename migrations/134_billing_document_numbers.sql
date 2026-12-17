-- Stable internal display numbers. UUIDs remain authoritative for all relationships.
-- Keep unknown past coverage dates null. Do not change amounts or historical dates.
SET LOCAL lock_timeout = '4s';
ALTER TABLE public.school_invoices
  ADD COLUMN invoice_no bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  ADD COLUMN billing_start date CHECK (
    billing_start BETWEEN DATE '2000-01-01' AND DATE '2099-12-01'
    AND extract(day FROM billing_start) = 1
  );
ALTER TABLE public.school_payments
  ADD COLUMN payment_no bigint GENERATED ALWAYS AS IDENTITY UNIQUE;

-- Supabase defaults can grant sequence access to API roles.
DO $$
DECLARE seq regclass;
        client_role text;
BEGIN
  FOREACH seq IN ARRAY ARRAY[
    pg_get_serial_sequence('public.school_invoices','invoice_no')::regclass,
    pg_get_serial_sequence('public.school_payments','payment_no')::regclass
  ] LOOP
    EXECUTE format('REVOKE ALL ON SEQUENCE %s FROM PUBLIC',seq);
    FOR client_role IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon','authenticated') LOOP
      EXECUTE format('REVOKE ALL ON SEQUENCE %s FROM %I',seq,client_role);
    END LOOP;
  END LOOP;
END $$;
