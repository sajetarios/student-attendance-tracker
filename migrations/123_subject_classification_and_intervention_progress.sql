-- Migration 123: Authoritative unified subject classification (Academic Subject,
-- Learning Intervention, Guidance Program), auditable ARAL / Homeroom Guidance
-- reconciliation, integrated intervention progress monitoring, and descriptive
-- Homeroom Guidance assessment storage. Strictly additive and idempotent.

-- 1. Extend existing unified school_subjects catalog with authoritative classification.
ALTER TABLE public.school_subjects
  ADD COLUMN IF NOT EXISTS subject_category TEXT NOT NULL DEFAULT 'ACADEMIC_SUBJECT';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'school_subjects_category_check'
      AND conrelid = 'public.school_subjects'::regclass
  ) THEN
    ALTER TABLE public.school_subjects
      ADD CONSTRAINT school_subjects_category_check
      CHECK (subject_category IN ('ACADEMIC_SUBJECT', 'LEARNING_INTERVENTION', 'GUIDANCE_PROGRAM'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS school_subjects_school_category_idx
  ON public.school_subjects (school_id, subject_category, active);

COMMENT ON COLUMN public.school_subjects.subject_category IS
  'Authoritative unified subject classification: ACADEMIC_SUBJECT (graded), LEARNING_INTERVENTION (e.g., ARAL under RA 12028 / DO 018, s. 2025), or GUIDANCE_PROGRAM (e.g., Homeroom Guidance under DM-OUCI-2021-346 / DepEd Advisory Nov. 18, 2021).';

-- 2. Safely link legacy unlinked class_periods to their unique existing catalog subject
--    in the same school and department (never creates duplicates or guesses across ambiguous rows).
WITH unique_catalog AS (
  SELECT school_id, department_id,
         lower(regexp_replace(btrim(subject_name), '[[:space:]]+', ' ', 'g')) AS norm_name,
         (array_agg(subject_id))[1] AS subject_id
  FROM public.school_subjects
  GROUP BY school_id, department_id, lower(regexp_replace(btrim(subject_name), '[[:space:]]+', ' ', 'g'))
  HAVING count(*) = 1
)
UPDATE public.class_periods p
SET subject_id = u.subject_id
FROM unique_catalog u
WHERE p.subject_id IS NULL
  AND p.school_id = u.school_id
  AND p.department_id = u.department_id
  AND p.subject_name IS NOT NULL
  AND btrim(p.subject_name) <> ''
  AND lower(regexp_replace(btrim(p.subject_name), '[[:space:]]+', ' ', 'g')) = u.norm_name;

-- 3. Transactional, idempotent, auditable reconciliation of verified existing ARAL
--    and Homeroom Guidance catalog entries. Preserves all historical schedules,
--    attendance, class records, grading rules, and finalized official SF9 reports.
DO $$
DECLARE
  rec record;
  target_cat TEXT;
  policy_ref TEXT;
BEGIN
  FOR rec IN
    SELECT subject_id, school_id, department_id, subject_name, subject_category
    FROM public.school_subjects
    WHERE subject_category = 'ACADEMIC_SUBJECT'
      AND subject_name !~* '(^|[^a-z])araling\s+panlipunan($|[^a-z])'
      AND (
        subject_name ~* '(^|[^a-z])aral($|[^a-z])'
        OR subject_name ~* '\yacademic\s+recovery\y'
        OR subject_name ~* '(^|[^a-z])home(room)?\s+guidance($|[^a-z])'
        OR subject_name ~* '(^|[^a-z])hgp($|[^a-z])'
      )
    FOR UPDATE
  LOOP
    IF rec.subject_name ~* '(^|[^a-z])aral($|[^a-z])' OR rec.subject_name ~* '\yacademic\s+recovery\y' THEN
      target_cat := 'LEARNING_INTERVENTION';
      policy_ref := 'RA 12028 / DepEd Order No. 018, s. 2025';
    ELSE
      target_cat := 'GUIDANCE_PROGRAM';
      policy_ref := 'DM-OUCI-2021-346 / DepEd Advisory Nov. 18, 2021 / DO 012, s. 2024';
    END IF;

    UPDATE public.school_subjects
    SET subject_category = target_cat, updated_at = NOW()
    WHERE school_id = rec.school_id AND subject_id = rec.subject_id;

    INSERT INTO public.audit_logs (
      school_id, actor_type, actor_user_id, action, entity_type, entity_id, details
    ) VALUES (
      rec.school_id,
      'SYSTEM',
      NULL,
      'SUBJECT_CATEGORY_RECONCILED',
      'school_subject',
      rec.subject_id::text,
      jsonb_build_object(
        'migration', '123_subject_classification_and_intervention_progress',
        'policy', policy_ref,
        'before', jsonb_build_object(
          'subjectId', rec.subject_id,
          'departmentId', rec.department_id,
          'subjectName', rec.subject_name,
          'subjectCategory', rec.subject_category
        ),
        'after', jsonb_build_object(
          'subjectId', rec.subject_id,
          'departmentId', rec.department_id,
          'subjectName', rec.subject_name,
          'subjectCategory', target_cat
        )
      )
    );
  END LOOP;
END $$;

-- 4. Integrated Intervention Progress Monitoring (tied directly to school_subjects,
--    school_years, and students; separate from regular academic grades).
CREATE TABLE IF NOT EXISTS public.learner_intervention_records (
  intervention_record_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id UUID NOT NULL REFERENCES public.schools(school_id) ON DELETE CASCADE,
  school_year_id UUID NOT NULL REFERENCES public.school_years(school_year_id) ON DELETE CASCADE,
  subject_id UUID NOT NULL,
  student_id TEXT NOT NULL,
  grade_level TEXT NOT NULL,
  section TEXT NOT NULL,
  target_competencies TEXT NOT NULL DEFAULT '',
  baseline_assessment JSONB,
  assessments JSONB NOT NULL DEFAULT '[]'::jsonb,
  intervention_status TEXT NOT NULL DEFAULT 'CONTINUE_INTERVENTION',
  status_rationale TEXT NOT NULL DEFAULT '',
  teacher_notes JSONB NOT NULL DEFAULT '[]'::jsonb,
  revision INTEGER NOT NULL DEFAULT 1,
  updated_by UUID REFERENCES public.school_users(user_id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT learner_intervention_records_unique
    UNIQUE (school_id, school_year_id, subject_id, student_id),
  CONSTRAINT learner_intervention_records_subject_fk
    FOREIGN KEY (school_id, subject_id)
    REFERENCES public.school_subjects(school_id, subject_id) ON DELETE RESTRICT,
  CONSTRAINT learner_intervention_records_student_fk
    FOREIGN KEY (school_id, student_id)
    REFERENCES public.students(school_id, student_id) ON DELETE CASCADE,
  CONSTRAINT learner_intervention_records_status_check
    CHECK (intervention_status IN (
      'CONTINUE_INTERVENTION',
      'EXTENDED_INTERVENTION',
      'ELIGIBLE_FOR_EXIT',
      'EXITED'
    ))
);

CREATE INDEX IF NOT EXISTS learner_intervention_records_section_idx
  ON public.learner_intervention_records (school_id, school_year_id, subject_id, grade_level, section);

CREATE INDEX IF NOT EXISTS learner_intervention_records_student_idx
  ON public.learner_intervention_records (school_id, school_year_id, student_id);

COMMENT ON TABLE public.learner_intervention_records IS
  'Integrated ARAL / Learning Intervention progress monitoring tied to school_subjects (LEARNING_INTERVENTION). Scores remain completely separate from regular academic grades.';

-- 5. Integrated Homeroom Guidance Descriptive Assessment (non-numerical scale:
--    NO, NI, D, SD, DC per DM-OUCI-2021-346 / DepEd Advisory Nov. 18, 2021).
CREATE TABLE IF NOT EXISTS public.learner_guidance_assessments (
  guidance_assessment_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id UUID NOT NULL REFERENCES public.schools(school_id) ON DELETE CASCADE,
  school_year_id UUID NOT NULL REFERENCES public.school_years(school_year_id) ON DELETE CASCADE,
  subject_id UUID NOT NULL,
  student_id TEXT NOT NULL,
  grade_level TEXT NOT NULL,
  section TEXT NOT NULL,
  term INTEGER NOT NULL CHECK (term BETWEEN 1 AND 3),
  overall_rating TEXT,
  domain_ratings JSONB NOT NULL DEFAULT '{}'::jsonb,
  observations TEXT NOT NULL DEFAULT '',
  revision INTEGER NOT NULL DEFAULT 1,
  updated_by UUID REFERENCES public.school_users(user_id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT learner_guidance_assessments_unique
    UNIQUE (school_id, school_year_id, subject_id, student_id, term),
  CONSTRAINT learner_guidance_assessments_subject_fk
    FOREIGN KEY (school_id, subject_id)
    REFERENCES public.school_subjects(school_id, subject_id) ON DELETE RESTRICT,
  CONSTRAINT learner_guidance_assessments_student_fk
    FOREIGN KEY (school_id, student_id)
    REFERENCES public.students(school_id, student_id) ON DELETE CASCADE,
  CONSTRAINT learner_guidance_assessments_rating_check
    CHECK (overall_rating IS NULL OR overall_rating IN ('NO', 'NI', 'D', 'SD', 'DC'))
);

CREATE INDEX IF NOT EXISTS learner_guidance_assessments_section_idx
  ON public.learner_guidance_assessments (school_id, school_year_id, subject_id, grade_level, section, term);

CREATE INDEX IF NOT EXISTS learner_guidance_assessments_student_idx
  ON public.learner_guidance_assessments (school_id, school_year_id, student_id, term);

COMMENT ON TABLE public.learner_guidance_assessments IS
  'Descriptive Homeroom Guidance Program assessments (NO/NI/D/SD/DC) tied to school_subjects (GUIDANCE_PROGRAM), kept separate from regular academic learning areas.';

-- 6. Fail-closed RLS and Supabase Data API privilege revocation on new tables.
DO $$
DECLARE
  tbl TEXT;
  r TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'learner_intervention_records',
    'learner_guidance_assessments'
  ] LOOP
    BEGIN
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tbl);
    EXCEPTION WHEN undefined_table OR insufficient_privilege THEN
      NULL;
    END;
    FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
        BEGIN
          EXECUTE format('REVOKE ALL ON TABLE public.%I FROM %I', tbl, r);
        EXCEPTION WHEN undefined_table OR insufficient_privilege THEN
          NULL;
        END;
      END IF;
    END LOOP;
  END LOOP;
END $$;
