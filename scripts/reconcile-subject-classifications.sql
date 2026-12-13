-- Read-only aggregate reconciliation audit for unified subject classification.
-- Returns aggregate counts only; never outputs learner or staff PII.
WITH catalog_audit AS (
  SELECT
    s.school_id,
    s.subject_id,
    s.subject_category,
    s.active,
    (
      s.subject_name !~* '(^|[^a-z])araling\s+panlipunan($|[^a-z])'
      AND (s.subject_name ~* '(^|[^a-z])aral($|[^a-z])' OR s.subject_name ~* '\yacademic\s+recovery\y')
    ) AS verified_aral,
    (
      s.subject_name ~* '(^|[^a-z])home(room)?\s+guidance($|[^a-z])'
      OR s.subject_name ~* '(^|[^a-z])hgp($|[^a-z])'
    ) AS verified_guidance,
    (
      s.subject_name !~* '(^|[^a-z])araling\s+panlipunan($|[^a-z])'
      AND s.subject_name !~* '(^|[^a-z])aral($|[^a-z])'
      AND s.subject_name !~* '\yacademic\s+recovery\y'
      AND s.subject_name !~* '(^|[^a-z])home(room)?\s+guidance($|[^a-z])'
      AND s.subject_name !~* '(^|[^a-z])hgp($|[^a-z])'
      AND s.subject_name ~* '\y(remedial|remediation|intervention|catch[\s-]?up|reading\s+recovery|numeracy\s+recovery|literacy\s+recovery|homeroom|guidance)\y'
    ) AS ambiguous_candidate
  FROM public.school_subjects s
)
SELECT
  subject_category,
  count(*) AS total_subjects,
  count(*) FILTER (WHERE active) AS active_subjects,
  count(*) FILTER (WHERE verified_aral AND subject_category <> 'LEARNING_INTERVENTION') AS misclassified_aral,
  count(*) FILTER (WHERE verified_guidance AND subject_category <> 'GUIDANCE_PROGRAM') AS misclassified_guidance,
  count(*) FILTER (WHERE ambiguous_candidate) AS ambiguous_for_review
FROM catalog_audit
GROUP BY subject_category
ORDER BY subject_category;
