-- Staging Smart Quiz: teacher-owned, school-isolated reviewed assessments.
CREATE TABLE IF NOT EXISTS quickplay_saved_quizzes (
  quiz_id UUID PRIMARY KEY,
  school_id UUID NOT NULL REFERENCES schools(school_id) ON DELETE CASCADE,
  teacher_user_id UUID NOT NULL,
  title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 120),
  settings JSONB NOT NULL CHECK(jsonb_typeof(settings)='object'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS quickplay_saved_quizzes_owner
  ON quickplay_saved_quizzes(school_id,teacher_user_id,created_at DESC);
ALTER TABLE quickplay_saved_quizzes ENABLE ROW LEVEL SECURITY;
DO $$
BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='anon') THEN
   EXECUTE 'REVOKE ALL ON quickplay_saved_quizzes FROM anon';
 END IF;
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN
   EXECUTE 'REVOKE ALL ON quickplay_saved_quizzes FROM authenticated';
 END IF;
END $$;
