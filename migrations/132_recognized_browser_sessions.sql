-- Personal recognition is tied to an expiring session, never to a permanent device ID.
-- It confers no permissions, does not extend a lease and is never an MFA exemption.
ALTER TABLE user_sessions ADD COLUMN recognized_browser text
 CHECK (recognized_browser IN ('Personal phone','Personal tablet','Personal computer','School device'));
ALTER TABLE student_sessions ADD COLUMN recognized_browser text
 CHECK (recognized_browser IN ('Personal phone','Personal tablet','Personal computer','School device'));
