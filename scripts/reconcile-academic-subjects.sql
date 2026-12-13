-- Read-only release preflight. Return aggregate counts without learner or staff identifiers.
-- A single candidate still requires verification against historical curriculum and assignment.
WITH academic_refs AS (
  SELECT 'Class record' AS source, school_id, department_id, subject FROM jhs_class_records
  UNION ALL
  SELECT 'Grading rule', school_id, department_id, subject FROM jhs_grading_rules
), evidence AS (
  SELECT school_id, department_id, subject_name AS name, subject_id FROM school_subjects
  UNION ALL
  SELECT school_id, department_id, subject_name, subject_id FROM class_periods WHERE subject_id IS NOT NULL
  UNION ALL
  SELECT s.school_id, s.department_id, a.details #>> '{before,subjectName}', s.subject_id
  FROM audit_logs a JOIN school_subjects s ON s.school_id = a.school_id AND s.subject_id::text = a.entity_id::text
  WHERE a.action = 'SUBJECT_RENAMED' AND a.entity_type = 'school_subject'
), candidates AS (
  SELECT DISTINCT school_id, department_id, lower(regexp_replace(btrim(name), '[[:space:]]+', ' ', 'g')) AS name, subject_id
  FROM evidence WHERE name IS NOT NULL
), matches AS (
  SELECT r.source, (
    SELECT count(*) FROM candidates c WHERE c.school_id = r.school_id AND c.department_id = r.department_id
      AND c.name = lower(regexp_replace(btrim(r.subject), '[[:space:]]+', ' ', 'g'))
  ) AS candidate_count FROM academic_refs r
)
SELECT source, count(*) AS records, count(*) FILTER (WHERE candidate_count = 1) AS single_candidate,
       count(*) FILTER (WHERE candidate_count = 0) AS unmatched,
       count(*) FILTER (WHERE candidate_count > 1) AS ambiguous
FROM matches GROUP BY source ORDER BY source;
