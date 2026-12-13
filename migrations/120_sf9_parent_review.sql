CREATE TABLE sf9_parent_reports (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 school_id uuid NOT NULL, year_id uuid NOT NULL REFERENCES school_years(school_year_id),
 student_id text NOT NULL, term integer NOT NULL CHECK (term BETWEEN 1 AND 3),
 version integer NOT NULL, grades jsonb NOT NULL, remark text NOT NULL,
 shared_by uuid NOT NULL REFERENCES school_users(user_id), shared_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(school_id,year_id,student_id,term,version),
 FOREIGN KEY(school_id,student_id) REFERENCES students(school_id,student_id)
);
CREATE TABLE sf9_parent_receipts (
 report_id uuid REFERENCES sf9_parent_reports(id), parent_id uuid REFERENCES school_users(user_id),
 acknowledged_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(report_id,parent_id)
);
ALTER TABLE sf9_parent_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE sf9_parent_receipts ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN
 IF EXISTS (SELECT FROM pg_roles WHERE rolname='anon') THEN REVOKE ALL ON sf9_parent_reports,sf9_parent_receipts FROM anon; END IF;
 IF EXISTS (SELECT FROM pg_roles WHERE rolname='authenticated') THEN REVOKE ALL ON sf9_parent_reports,sf9_parent_receipts FROM authenticated; END IF;
END $$;
