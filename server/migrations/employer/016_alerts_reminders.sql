-- Candidate alerts: "tell me when a new candidate like this joins near me". Checked every few minutes
-- (services/alerts.js); candidates come from the Job Seeker project, only visible profiles, by their public point.
CREATE TABLE IF NOT EXISTS candidate_alerts (
  id              bigserial PRIMARY KEY,
  user_id         uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  care_category   text CHECK (care_category IS NULL OR care_category ~ '^[a-z-]{2,40}$'),
  job_category    text CHECK (job_category IS NULL OR job_category ~ '^[a-z0-9-]{2,40}$'),
  zip             text NOT NULL CHECK (zip ~ '^\d{5}$'),
  place           text NOT NULL CHECK (length(place) <= 120),
  lat             double precision NOT NULL,
  lng             double precision NOT NULL,
  radius          int NOT NULL CHECK (radius BETWEEN 1 AND 500),
  email           boolean NOT NULL DEFAULT true,
  active          boolean NOT NULL DEFAULT true,
  last_checked_at timestamptz NOT NULL DEFAULT now(),
  last_sent_at    timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS candidate_alerts_user_idx ON candidate_alerts (user_id);
CREATE INDEX IF NOT EXISTS candidate_alerts_due_idx ON candidate_alerts (last_checked_at) WHERE active;

-- Reminders an employer sets for themselves. Delivered as a notification (and an email when chosen).
CREATE TABLE IF NOT EXISTS reminders (
  id          bigserial PRIMARY KEY,
  user_id     uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  title       text NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
  note        text CHECK (note IS NULL OR length(note) <= 500),
  remind_at   timestamptz NOT NULL,
  link        text CHECK (link IS NULL OR (length(link) <= 300 AND link LIKE '/%')),
  email       boolean NOT NULL DEFAULT true,
  sent_at     timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS reminders_user_idx ON reminders (user_id, remind_at);
CREATE INDEX IF NOT EXISTS reminders_due_idx ON reminders (remind_at) WHERE sent_at IS NULL;
