-- Job alerts: "tell me when a new job like this is posted near me". Checked every few minutes (services/alerts.js);
-- one notification per alert per check, only when new jobs were published since the last check.
CREATE TABLE IF NOT EXISTS job_alerts (
  id              bigserial PRIMARY KEY,
  user_id         uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  section         text NOT NULL DEFAULT 'special' CHECK (section IN ('special', 'care', 'all')),
  keywords        text CHECK (keywords IS NULL OR length(keywords) <= 80),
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
CREATE INDEX IF NOT EXISTS job_alerts_user_idx ON job_alerts (user_id);
CREATE INDEX IF NOT EXISTS job_alerts_due_idx ON job_alerts (last_checked_at) WHERE active;

-- Reminders a member sets for themselves ("call the restaurant back at 3 pm"). Delivered as a notification (and
-- an email when chosen) once remind_at has passed.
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
