CREATE TABLE sf9_adviser_comments (
 school_id uuid NOT NULL, year_id uuid REFERENCES school_years(school_year_id), student_id text NOT NULL,
 term smallint CHECK(term BETWEEN 1 AND 3), remark text NOT NULL CHECK(length(remark)<=400),
 revision integer NOT NULL, updated_by uuid NOT NULL,
 PRIMARY KEY(school_id,year_id,student_id,term),
 FOREIGN KEY(school_id,student_id) REFERENCES students(school_id,student_id)
);
CREATE TABLE sf9_attendance_months (
 submission_id uuid REFERENCES sf2_submissions(submission_id) ON DELETE CASCADE,
 student_id text, days integer NOT NULL, present integer NOT NULL, absent integer NOT NULL,
 PRIMARY KEY(submission_id,student_id), CHECK(present+absent=days)
);
ALTER TABLE sf9_adviser_comments ENABLE ROW LEVEL SECURITY;
ALTER TABLE sf9_attendance_months ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN
 IF EXISTS(SELECT FROM pg_roles WHERE rolname='anon') THEN REVOKE ALL ON sf9_adviser_comments,sf9_attendance_months FROM anon; END IF;
 IF EXISTS(SELECT FROM pg_roles WHERE rolname='authenticated') THEN REVOKE ALL ON sf9_adviser_comments,sf9_attendance_months FROM authenticated; END IF;
END $$;
