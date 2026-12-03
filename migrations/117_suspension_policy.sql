-- Operational policy is independent of the attachment and acknowledgment history.
ALTER TABLE school_memoranda
 ADD COLUMN suspension_scope text CHECK(suspension_scope IN ('LEARNERS','PERSONNEL','COMBINED')),
 ADD COLUMN suspension_start time,
 ADD COLUMN work_arrangement text CHECK(work_arrangement IN ('SUSPENDED','REMOTE')),
 ADD COLUMN essential_ids uuid[] NOT NULL DEFAULT '{}',
 ADD COLUMN resumed_on date,
 ADD COLUMN resumed_at_time time,
 ADD COLUMN supersedes uuid,
 ADD FOREIGN KEY(school_id,supersedes) REFERENCES school_memoranda(school_id,memo_id);
ALTER TABLE school_calendar_exceptions ADD COLUMN resumption_time time;
CREATE INDEX school_suspension_lookup ON school_memoranda(school_id,effective_date,end_date)
 WHERE suspension_scope IS NOT NULL;
ALTER TABLE school_memo_audit DROP CONSTRAINT school_memo_audit_action_check;
ALTER TABLE school_memo_audit ADD CHECK(action IN ('PUBLISHED','ARCHIVED','REVOKED','RESUMPTION','RECONCILED'));

-- A linked exception or an explicit audited dismissal time is authoritative.
-- Early announcement-only notices without a time use their documented date range.
UPDATE school_memoranda m SET suspension_scope='LEARNERS', suspension_start=COALESCE(
 (SELECT e.suspension_time FROM school_calendar_exceptions e WHERE e.school_id=m.school_id AND e.memo_id=m.memo_id ORDER BY e.calendar_date LIMIT 1),
 (SELECT (a.detail->>'dismissalTime')::time FROM school_memo_audit a WHERE a.school_id=m.school_id AND a.memo_id=m.memo_id AND a.action='PUBLISHED' AND a.detail->>'dismissalTime' ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' ORDER BY a.created_at LIMIT 1))
 WHERE suspension_scope IS NULL AND category='CLASS_SUSPENSION' AND archived_at IS NULL AND audience='ALL_USERS'
 AND effective_date IS NOT NULL AND end_date IS NOT NULL;

WITH candidates AS (
 SELECT m.*, d::date AS day,count(*) OVER(PARTITION BY school_id,d) AS candidates
 FROM school_memoranda m CROSS JOIN LATERAL generate_series(m.effective_date,m.end_date,interval '1 day') d
 WHERE suspension_scope='LEARNERS' AND archived_at IS NULL AND (resumed_on IS NULL OR d::date<resumed_on)
), repaired AS (
 INSERT INTO school_calendar_exceptions(school_id,calendar_date,title,exception_type,notes,created_by_user_id,suspension_time,memo_id,updated_at)
 SELECT school_id,day,left(title,140),'CLASS_SUSPENSION',left(summary,500),published_by,suspension_start,memo_id,published_at
 FROM candidates WHERE candidates=1 ON CONFLICT(school_id,calendar_date) DO NOTHING
 RETURNING school_id,memo_id,calendar_date
)
INSERT INTO school_memo_audit(school_id,memo_id,actor_user_id,action,detail)
 SELECT r.school_id,r.memo_id,m.published_by,'RECONCILED',jsonb_build_object('dates',array_agg(calendar_date ORDER BY calendar_date))
 FROM repaired r JOIN school_memoranda m USING(school_id,memo_id) GROUP BY r.school_id,r.memo_id,m.published_by;

CREATE FUNCTION personnel_suspension(p_school uuid,p_employee uuid,p_date date)
 RETURNS TABLE(cutoff time,resumption time,arrangement text,title text) LANGUAGE sql STABLE AS $$
 SELECT m.suspension_start,CASE WHEN p_date=m.resumed_on THEN m.resumed_at_time END,m.work_arrangement,m.title FROM school_memoranda m
 WHERE m.school_id=p_school AND m.suspension_scope IN ('PERSONNEL','COMBINED')
 AND p_date>=m.effective_date AND (m.end_date IS NULL OR p_date<=m.end_date)
 AND (m.resumed_on IS NULL OR p_date<m.resumed_on OR (p_date=m.resumed_on AND m.resumed_at_time IS NOT NULL))
 AND (m.archived_at IS NULL OR p_date<(m.archived_at AT TIME ZONE 'Asia/Manila')::date)
 AND NOT(p_employee=ANY(m.essential_ids))
 ORDER BY m.suspension_start NULLS FIRST,m.published_at LIMIT 1
$$;

CREATE FUNCTION suspension_overlaps(starts time, resumes time, period_start time, period_end time)
 RETURNS boolean LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
 SELECT (starts IS NULL OR period_end>starts) AND (resumes IS NULL OR period_start<resumes)
$$;

-- Timetable navigation can request dates beyond the offline projection horizon.
CREATE FUNCTION learner_suspension_days(p_school uuid,first_day date,last_day date)
 RETURNS TABLE(calendar_date date,title text,suspension_time time,resumption_time time) LANGUAGE sql STABLE AS $$
 SELECT d::date,m.title,m.suspension_start,CASE WHEN d::date=m.resumed_on THEN m.resumed_at_time END
 FROM school_memoranda m CROSS JOIN LATERAL generate_series(GREATEST(first_day,m.effective_date),
  LEAST(last_day,m.resumed_on-CASE WHEN m.resumed_at_time IS NULL THEN 1 ELSE 0 END),interval '1 day') d
 WHERE m.school_id=p_school AND m.suspension_scope IN ('LEARNERS','COMBINED') AND m.end_date IS NULL
 AND m.archived_at IS NULL AND NOT EXISTS(SELECT 1 FROM school_calendar_exceptions e WHERE e.school_id=m.school_id AND e.calendar_date=d::date)
$$;
