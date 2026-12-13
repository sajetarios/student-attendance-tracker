-- QuickPlay staging pilot: school-scoped transient classroom game sessions.
-- Student free-text guesses are never stored; only a boolean result is retained.
-- Existing attendance, DTR, and classroom records are not modified.
CREATE TABLE IF NOT EXISTS quickplay_live_sessions (
  session_id UUID PRIMARY KEY,
  school_id UUID NOT NULL REFERENCES schools(school_id) ON DELETE CASCADE,
  teacher_user_id UUID NOT NULL,
  grade_key TEXT NOT NULL CHECK (length(grade_key) BETWEEN 1 AND 100),
  section_key TEXT NOT NULL CHECK (length(section_key) BETWEEN 1 AND 100),
  kind TEXT NOT NULL CHECK (kind IN ('wheel','sprint','vote','detective')),
  settings JSONB NOT NULL DEFAULT '{}'::jsonb,
  round INTEGER NOT NULL DEFAULT 0 CHECK (round BETWEEN 0 AND 100),
  score_a INTEGER NOT NULL DEFAULT 0 CHECK (score_a BETWEEN 0 AND 5),
  score_b INTEGER NOT NULL DEFAULT 0 CHECK (score_b BETWEEN 0 AND 5),
  revealed INTEGER NOT NULL DEFAULT 0 CHECK (revealed BETWEEN 0 AND 40),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL,
  closed_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS quickplay_live_active_class
  ON quickplay_live_sessions (school_id,grade_key,section_key,created_at DESC)
  WHERE closed_at IS NULL;
CREATE INDEX IF NOT EXISTS quickplay_live_teacher
  ON quickplay_live_sessions (school_id,teacher_user_id,created_at DESC);
CREATE INDEX IF NOT EXISTS quickplay_live_expiry
  ON quickplay_live_sessions (expires_at);

CREATE TABLE IF NOT EXISTS quickplay_live_responses (
  response_id UUID PRIMARY KEY,
  session_id UUID NOT NULL REFERENCES quickplay_live_sessions(session_id) ON DELETE CASCADE,
  student_id TEXT NOT NULL CHECK (length(student_id) BETWEEN 1 AND 200),
  round INTEGER NOT NULL CHECK (round BETWEEN 0 AND 100),
  answer TEXT NOT NULL CHECK (answer IN ('0','1','ready','correct','incorrect')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (session_id,student_id,round)
);
CREATE INDEX IF NOT EXISTS quickplay_live_response_round
  ON quickplay_live_responses (session_id,round,answer);

-- No direct student/client access to these tables. Only the server API applies
-- session ownership, class authorization and response limits.
ALTER TABLE quickplay_live_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE quickplay_live_responses ENABLE ROW LEVEL SECURITY;
-- On PostgreSQL installations without Supabase-specific roles, RLS remains enabled.
-- No direct grants are made. Only the database-owning Node server accesses these tables.
