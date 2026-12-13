CREATE TABLE jhs_class_records (
 school_id uuid REFERENCES schools ON DELETE CASCADE, year_id uuid REFERENCES school_years ON DELETE CASCADE,
 grade text, section text, subject text, department_id uuid, term integer CHECK(term BETWEEN 1 AND 3),
 revision integer NOT NULL, activities jsonb NOT NULL, submitted jsonb,
 PRIMARY KEY(school_id,year_id,grade,section,subject,department_id,term)
);
CREATE TABLE jhs_grading_rules (
 school_id uuid REFERENCES schools ON DELETE CASCADE, year_id uuid REFERENCES school_years ON DELETE CASCADE,
 grade text, subject text, department_id uuid, weights integer[] NOT NULL, confirmed_by uuid NOT NULL,
 PRIMARY KEY(school_id,year_id,grade,subject,department_id)
);
ALTER TABLE jhs_class_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE jhs_grading_rules ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN
 IF EXISTS (SELECT FROM pg_roles WHERE rolname='anon') THEN REVOKE ALL ON jhs_class_records,jhs_grading_rules FROM anon; END IF;
 IF EXISTS (SELECT FROM pg_roles WHERE rolname='authenticated') THEN REVOKE ALL ON jhs_class_records,jhs_grading_rules FROM authenticated; END IF;
END $$;
