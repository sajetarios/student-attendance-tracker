CREATE TABLE classroom_activities (
  activity_id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools(school_id) ON DELETE CASCADE,
  teacher_user_id uuid NOT NULL,
  grade_key text NOT NULL,
  section_key text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('pulse','parking','flash','brain','cloud','confidence')),
  settings jsonb NOT NULL,
  round integer NOT NULL DEFAULT 0 CHECK (round >= 0),
  revealed boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  ends_at timestamptz NOT NULL,
  closed_at timestamptz,
  FOREIGN KEY (school_id, teacher_user_id) REFERENCES school_users(school_id, user_id) ON DELETE CASCADE
);

CREATE INDEX classroom_activities_class_idx
  ON classroom_activities (school_id, grade_key, section_key, created_at DESC);
CREATE INDEX classroom_activities_teacher_idx
  ON classroom_activities (school_id, teacher_user_id, grade_key, section_key, created_at DESC);

CREATE TABLE classroom_activity_responses (
  response_id uuid PRIMARY KEY,
  activity_id uuid NOT NULL REFERENCES classroom_activities(activity_id) ON DELETE CASCADE,
  responder_id text REFERENCES students(student_id) ON DELETE CASCADE,
  round integer NOT NULL CHECK (round >= 0),
  answer text NOT NULL,
  approved boolean NOT NULL DEFAULT false,
  answered boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX classroom_activity_responses_round_idx
  ON classroom_activity_responses (activity_id, round, responder_id);

CREATE TABLE classroom_participation_events (
  operation_id uuid PRIMARY KEY,
  school_id uuid NOT NULL REFERENCES schools(school_id) ON DELETE CASCADE,
  teacher_user_id uuid NOT NULL,
  school_date date NOT NULL,
  grade_key text NOT NULL,
  section_key text NOT NULL,
  meeting text NOT NULL,
  student_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  undone_at timestamptz,
  FOREIGN KEY (school_id, teacher_user_id) REFERENCES school_users(school_id, user_id) ON DELETE CASCADE,
  FOREIGN KEY (school_id, student_id) REFERENCES students(school_id, student_id) ON DELETE CASCADE
);

CREATE INDEX classroom_participation_meeting_idx
  ON classroom_participation_events (school_id, teacher_user_id, school_date, grade_key, section_key, meeting);

ALTER TABLE classroom_activities ENABLE ROW LEVEL SECURITY;
ALTER TABLE classroom_activity_responses ENABLE ROW LEVEL SECURITY;
ALTER TABLE classroom_participation_events ENABLE ROW LEVEL SECURITY;
