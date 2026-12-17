-- Internal accounting only. No entitlement triggers, payment processor or scheduled collection.
ALTER TABLE school_subscriptions
 ADD COLUMN agreed_price_php numeric(12,2) CHECK(agreed_price_php>=0),
 ADD COLUMN discount_php numeric(12,2) NOT NULL DEFAULT 0,
 ADD CONSTRAINT agreed_discount CHECK(discount_php>=0 AND discount_php<=coalesce(agreed_price_php,0));

CREATE TABLE school_invoices (
 school_id uuid NOT NULL REFERENCES schools,
 invoice_id uuid PRIMARY KEY,
 issued_at timestamptz NOT NULL DEFAULT now(),
 due_on date NOT NULL,
 amount_php numeric(12,2) NOT NULL CHECK(amount_php>0),
 months int NOT NULL CHECK(months BETWEEN 1 AND 12),
 monthly_php numeric(12,2) NOT NULL CHECK(monthly_php>0),
 CHECK(amount_php=months*monthly_php),
 UNIQUE(school_id,invoice_id)
);
CREATE INDEX invoice_by_school ON school_invoices(school_id,issued_at DESC);
CREATE TABLE school_payments (
 school_id uuid NOT NULL,
 invoice_id uuid NOT NULL,
 payment_id uuid PRIMARY KEY,
 paid_php numeric(12,2) NOT NULL CHECK(paid_php>0),
 reference varchar(48) NOT NULL CHECK(reference ~ '^[A-Z0-9][A-Z0-9-]{2,47}$'),
 recorded_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(school_id,reference),
 FOREIGN KEY(school_id,invoice_id) REFERENCES school_invoices(school_id,invoice_id)
);
CREATE INDEX payments_by_invoice ON school_payments(school_id,invoice_id);

-- Deliberately limited to predefined issues and responses. No names, free text or attachments.
CREATE TABLE support_requests (
 school_id uuid NOT NULL REFERENCES schools,
 ticket_id uuid PRIMARY KEY,
 requested_by uuid NOT NULL,
 requester_type text NOT NULL CHECK(requester_type IN ('SCHOOL_USER','STUDENT')),
 topic text NOT NULL CHECK(topic IN ('Attendance','Offline sync','School setup','Reports','Account access','Class schedules','Grades','Notifications')),
 priority text NOT NULL CHECK(priority IN ('Normal','High','Urgent')),
 status text NOT NULL DEFAULT 'Open' CHECK(status IN ('Open','In progress','Resolved')),
 updated_at timestamptz NOT NULL DEFAULT now(),
 thread jsonb NOT NULL CHECK(jsonb_typeof(thread)='array'),
 revision int NOT NULL DEFAULT 1
);
CREATE INDEX support_scope ON support_requests(school_id,requester_type,requested_by,updated_at DESC);
CREATE INDEX support_recent ON support_requests(updated_at DESC);

CREATE TABLE school_service_settings (
 school_id uuid PRIMARY KEY REFERENCES schools,
 retain_until date,
 archived_at timestamptz,
 notify_setup boolean NOT NULL DEFAULT false,
 device_checked_at timestamptz,
 security_checked_at timestamptz
);
CREATE TABLE service_windows (
 window_id uuid PRIMARY KEY,
 starts_at timestamptz NOT NULL, ends_at timestamptz NOT NULL,
 CHECK(ends_at>starts_at),
 service text NOT NULL CHECK(service IN ('School portals','Reports','Attendance sync','Account access'))
);

DO $$
DECLARE item text;
BEGIN
 FOREACH item IN ARRAY ARRAY['school_invoices','school_payments','support_requests','school_service_settings','service_windows'] LOOP
  EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',item);
  EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC',item);
  IF EXISTS(SELECT FROM pg_roles WHERE rolname='anon') THEN
   EXECUTE format('REVOKE ALL ON public.%I FROM anon',item);
  END IF;
  IF EXISTS(SELECT FROM pg_roles WHERE rolname='authenticated') THEN
   EXECUTE format('REVOKE ALL ON public.%I FROM authenticated',item);
  END IF;
 END LOOP;
END $$;
