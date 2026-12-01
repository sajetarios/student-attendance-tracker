-- Staging-only Quiz Battle extension; no production schema changes.
ALTER TABLE quickplay_live_sessions DROP CONSTRAINT IF EXISTS quickplay_live_sessions_kind_check;
ALTER TABLE quickplay_live_sessions
  ADD CONSTRAINT quickplay_live_sessions_kind_check
  CHECK (kind IN ('wheel','sprint','vote','detective','quiz'));
ALTER TABLE quickplay_live_sessions
  ADD COLUMN IF NOT EXISTS question_started_at TIMESTAMPTZ;

ALTER TABLE quickplay_live_responses DROP CONSTRAINT IF EXISTS quickplay_live_responses_answer_check;
ALTER TABLE quickplay_live_responses
  ADD CONSTRAINT quickplay_live_responses_answer_check
  CHECK (answer IN ('0','1','2','3','ready','correct','incorrect'));
ALTER TABLE quickplay_live_responses
  ADD COLUMN IF NOT EXISTS team_index SMALLINT CHECK (team_index IN (0,1)),
  ADD COLUMN IF NOT EXISTS awarded_points SMALLINT DEFAULT 0 CHECK (awarded_points IN (0,1));
CREATE INDEX IF NOT EXISTS quickplay_quiz_scores
  ON quickplay_live_responses (session_id,team_index) WHERE awarded_points=1;

-- Extra hardening when the staging database has Supabase API roles.
DO $$
BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='anon') THEN
   EXECUTE 'REVOKE ALL ON quickplay_live_sessions, quickplay_live_responses FROM anon';
 END IF;
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN
   EXECUTE 'REVOKE ALL ON quickplay_live_sessions, quickplay_live_responses FROM authenticated';
 END IF;
END $$;
