-- Job collection, part 3: two more public sources, requirement flags for filtering, and a company registry
-- that finds Greenhouse and Lever job boards on its own (the collector validates each one through the public API).

-- ---------- Sources: Remote OK and Arbeitnow ----------
ALTER TABLE job_sources DROP CONSTRAINT IF EXISTS job_sources_kind_check;
ALTER TABLE job_sources ADD CONSTRAINT job_sources_kind_check
  CHECK (kind IN ('greenhouse', 'lever', 'ashby', 'smartrecruiters', 'rss', 'authorized_api', 'remoteok', 'arbeitnow'));

INSERT INTO job_sources (name, kind, identifier, config, terms_note, enabled, interval_hours) VALUES
  ('Remote OK', 'remoteok', 'remoteok', '{"specialOnly": true}',
   'Public Remote OK API (https://remoteok.com/api). Its terms: link back to the Remote OK job page (a followed link) and name Remote OK as the source; do not use the Remote OK logo. Every listing there is remote, and this site keeps only onsite US jobs, so most listings are skipped.',
   true, 12),
  ('Arbeitnow', 'arbeitnow', 'arbeitnow', '{"specialOnly": true, "maxPages": 5}',
   'Public Arbeitnow Job Board API (https://www.arbeitnow.com/api/job-board-api), no key. Arbeitnow asks commercial users to agree a monthly fee with them first: switch this source on only after that is arranged. Most listings are in Germany; only onsite US jobs are kept.',
   false, 24)
ON CONFLICT (kind, identifier) DO NOTHING;

-- ---------- Jobs: what the listing itself says (NULL = the listing does not say) ----------
ALTER TABLE jobs
  ADD COLUMN IF NOT EXISTS is_remote           boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS salary_currency     char(3) NOT NULL DEFAULT 'USD',
  ADD COLUMN IF NOT EXISTS entry_level         boolean NOT NULL DEFAULT false,  -- the listing says entry level, no or little experience
  ADD COLUMN IF NOT EXISTS experience_required text CHECK (experience_required IN ('none', 'little', 'some')),
  ADD COLUMN IF NOT EXISTS education_required  text CHECK (education_required IN ('none', 'high_school', 'degree')),
  ADD COLUMN IF NOT EXISTS skilled_trade       boolean NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS jobs_requirements_idx ON jobs (entry_level, experience_required, education_required) WHERE status = 'published';
CREATE INDEX IF NOT EXISTS jobs_trade_idx ON jobs (skilled_trade) WHERE status = 'published' AND skilled_trade;
CREATE INDEX IF NOT EXISTS jobs_seen_idx ON jobs (source_id, last_seen_at) WHERE source_id IS NOT NULL;

-- ---------- Company registry (Greenhouse and Lever boards) ----------
CREATE TABLE IF NOT EXISTS companies (
  id                     bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_name           text NOT NULL CHECK (length(company_name) BETWEEN 1 AND 160),
  greenhouse_board_token text UNIQUE CHECK (greenhouse_board_token ~ '^[A-Za-z0-9_-]{2,80}$'),
  lever_site_identifier  text UNIQUE CHECK (lever_site_identifier ~ '^[A-Za-z0-9_-]{2,80}$'),
  website                text CHECK (website ~ '^https?://'),
  source_type            text NOT NULL DEFAULT 'manual' CHECK (source_type IN ('manual', 'discovered')),
  discovered_from        text,                    -- e.g. "application link on Jooble"
  is_active              boolean NOT NULL DEFAULT true,
  check_status           text NOT NULL DEFAULT 'pending' CHECK (check_status IN ('pending', 'valid', 'not_found', 'error')),
  check_note             text,
  open_jobs              int,                     -- jobs on the board at the last check
  last_checked_at        timestamptz,
  greenhouse_source_id   bigint REFERENCES job_sources (id) ON DELETE SET NULL,
  lever_source_id        bigint REFERENCES job_sources (id) ON DELETE SET NULL,
  created_by             uuid,                    -- admin id (Admin project); NULL when discovered
  created_at             timestamptz NOT NULL DEFAULT now(),
  CHECK (greenhouse_board_token IS NOT NULL OR lever_site_identifier IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS companies_check_idx ON companies (is_active, last_checked_at NULLS FIRST);

-- Every board identifier the discovery step has tried, found or not, so it is never probed twice in a row.
CREATE TABLE IF NOT EXISTS company_board_checks (
  platform    text NOT NULL CHECK (platform IN ('greenhouse', 'lever')),
  identifier  text NOT NULL,
  found       boolean NOT NULL,
  board_name  text,
  checked_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (platform, identifier)
);

-- Companies already collected as sources join the registry.
INSERT INTO companies (company_name, greenhouse_board_token, source_type, check_status, greenhouse_source_id, is_active)
SELECT coalesce(config->>'company', name), identifier, 'manual', 'valid', id, enabled FROM job_sources
WHERE kind = 'greenhouse' AND identifier ~ '^[A-Za-z0-9_-]{2,80}$'
ON CONFLICT DO NOTHING;
INSERT INTO companies (company_name, lever_site_identifier, source_type, check_status, lever_source_id, is_active)
SELECT coalesce(config->>'company', name), identifier, 'manual', 'valid', id, enabled FROM job_sources
WHERE kind = 'lever' AND identifier ~ '^[A-Za-z0-9_-]{2,80}$'
ON CONFLICT DO NOTHING;

UPDATE collection_settings
   SET value = value || '{"discovery": true, "discovery_checks": 40}'::jsonb
 WHERE key = 'collection' AND NOT value ? 'discovery';

-- Discovery runs are recorded with the other runs.
ALTER TABLE collection_runs DROP CONSTRAINT IF EXISTS collection_runs_kind_check;
ALTER TABLE collection_runs ADD CONSTRAINT collection_runs_kind_check CHECK (kind IN ('collect', 'verify', 'discover'));
