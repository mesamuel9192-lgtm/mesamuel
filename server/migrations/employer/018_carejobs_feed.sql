-- CareJobs.Now standard XML feed (https://carejobs.now/feeds/standard.xml): free, no key, offered to job sites.
-- Rules from https://carejobs.now/job-feed: each listing links to the url the feed gives for it; pay is shown as the
-- feed states it and names CareJobs.Now as the source, with a link; read the whole file about once a day; a
-- reference number that is no longer in a complete file has closed; the file is not passed on to anyone else.
-- Only caregiving jobs of the eight care job types below are imported (they show in Care Jobs, never Special Jobs).
-- The import runs in the Node backend (server/src/services/careFeed.js), not the Python collector.

-- ---------- Source kind ----------
ALTER TABLE job_sources DROP CONSTRAINT IF EXISTS job_sources_kind_check;
ALTER TABLE job_sources ADD CONSTRAINT job_sources_kind_check
  CHECK (kind IN ('greenhouse', 'lever', 'ashby', 'smartrecruiters', 'rss', 'authorized_api', 'remoteok', 'arbeitnow', 'xml_feed'));

INSERT INTO job_sources (name, kind, identifier, config, terms_note, enabled, requires_review, interval_hours)
VALUES ('CareJobs.Now', 'xml_feed', 'https://carejobs.now/feeds/standard.xml',
        '{"url": "https://carejobs.now", "feed": "carejobs", "careOnly": true}',
        'Free standard feed offered to job sites (https://carejobs.now/job-feed): no account or key. Each listing links to the url the feed gives; pay figures credit CareJobs.Now with a link; read about once a day; the file is not sold or passed on.',
        true, false, 24)
ON CONFLICT (kind, identifier) DO NOTHING;

-- ---------- Care job types ----------
-- What kind of caregiving job a listing is. Set only from the listing's own title (never guessed from elsewhere).
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS care_job_type text CHECK (care_job_type IN (
  'caregiver', 'home-health-aide', 'cna', 'personal-care-assistant', 'direct-support-professional',
  'nursing-assistant', 'housekeeper', 'companion-caregiver'));
CREATE INDEX IF NOT EXISTS jobs_care_job_type_idx ON jobs (care_job_type, status) WHERE care_job_type IS NOT NULL;

-- ---------- Pay as the listing states it ----------
-- salary_text: the feed's salary field word for word. pay_min/pay_max/pay_unit are filled only when the feed gives
-- figures per hour or per year; other periods (week, month, day) keep the figures here and are never converted.
ALTER TABLE jobs
  ADD COLUMN IF NOT EXISTS salary_text   text CHECK (char_length(salary_text) <= 200),
  ADD COLUMN IF NOT EXISTS salary_period text CHECK (salary_period IN ('hour', 'day', 'week', 'month', 'year')),
  ADD COLUMN IF NOT EXISTS salary_min    numeric(12,2),
  ADD COLUMN IF NOT EXISTS salary_max    numeric(12,2);

-- ---------- Location filters (state and city) ----------
CREATE INDEX IF NOT EXISTS locations_state_city_idx ON locations (state, lower(city));

-- ---------- One import at a time ----------
-- A run row in 'running' state older than 15 minutes is treated as dead (a function stops after 5 minutes at most).
CREATE INDEX IF NOT EXISTS collection_runs_running_idx ON collection_runs (source_id) WHERE status = 'running';
