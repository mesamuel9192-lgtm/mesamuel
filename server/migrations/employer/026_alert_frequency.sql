-- Candidate alerts (Employer project).
-- How often an alert is sent: as soon as something new is found (checked every 5 minutes), hourly, daily or weekly.
-- Each check covers everything new since the one before, so nothing is sent twice and nothing is missed.
-- stop_token: a random key for the "stop these emails" link in alert emails (turns off that alert's emails only).
ALTER TABLE candidate_alerts ADD COLUMN IF NOT EXISTS frequency text NOT NULL DEFAULT 'instant' CHECK (frequency IN ('instant', 'hourly', 'daily', 'weekly'));
ALTER TABLE candidate_alerts ADD COLUMN IF NOT EXISTS stop_token text NOT NULL DEFAULT replace(gen_random_uuid()::text, '-', '');
CREATE UNIQUE INDEX IF NOT EXISTS candidate_alerts_stop_token_idx ON candidate_alerts (stop_token);
