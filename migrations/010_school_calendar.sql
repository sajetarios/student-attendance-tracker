-- Optional school-specific holidays, suspensions, and makeup class days.
-- Missing overrides retain the existing Monday-Friday instructional calendar.
CREATE TABLE school_calendar_dates (
  school_id UUID NOT NULL REFERENCES schools(school_id) ON DELETE CASCADE,
  school_date DATE NOT NULL,
  is_instructional BOOLEAN NOT NULL,
  title TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 160),
  recorded_by_user_id UUID NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (school_id, school_date),
  FOREIGN KEY (school_id, recorded_by_user_id) REFERENCES school_users(school_id, user_id)
);
