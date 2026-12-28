-- Feedback and "Contact us" messages from visitors and members (Website project: site content, not account data).
-- Read and handled in Admin → Feedback. user_id/role: set by the server from the session, never from the form.
CREATE TABLE feedback (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  created_at  timestamptz NOT NULL DEFAULT now(),
  kind        text NOT NULL CHECK (kind IN ('feedback', 'question', 'safety', 'business', 'press', 'other')),
  rating      smallint CHECK (rating BETWEEN 1 AND 5),
  name        text CHECK (length(name) <= 120),
  email       text CHECK (length(email) <= 254),
  message     text NOT NULL CHECK (length(message) BETWEEN 1 AND 4000),
  page        text CHECK (length(page) <= 300),
  user_id     uuid,
  role        text CHECK (role IN ('caregiver', 'employer')),
  ip          inet,
  user_agent  text CHECK (length(user_agent) <= 300),
  status      text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'read', 'done')),
  handled_by  uuid,
  handled_at  timestamptz
);
CREATE INDEX feedback_created_idx ON feedback (created_at DESC);
CREATE INDEX feedback_status_idx ON feedback (status, created_at DESC);
CREATE INDEX feedback_ip_idx ON feedback (ip, created_at DESC);
