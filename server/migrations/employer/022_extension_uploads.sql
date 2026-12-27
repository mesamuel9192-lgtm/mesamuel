-- Jobs uploaded by an admin's browser extension (the "Bandana to SkillJob" extension, which reads bandana.com in the
-- admin's own browser with Bandana's approval). Uploads go to POST /api/ingest/jobs with a per-source upload key.
-- The source starts switched off and holds every job for review: an admin writes why collecting is permitted,
-- switches it on and makes an upload key in Admin -> Job collection -> Sources.

ALTER TABLE job_sources DROP CONSTRAINT IF EXISTS job_sources_kind_check;
ALTER TABLE job_sources ADD CONSTRAINT job_sources_kind_check
  CHECK (kind IN ('greenhouse', 'lever', 'ashby', 'smartrecruiters', 'rss', 'authorized_api', 'remoteok', 'arbeitnow', 'xml_feed', 'extension'));

-- One upload key per source. Only a SHA-256 hash is stored; the key itself is shown once, when it is made.
CREATE TABLE IF NOT EXISTS ingest_keys (
  source_id    bigint PRIMARY KEY REFERENCES job_sources (id) ON DELETE CASCADE,
  key_hash     text NOT NULL UNIQUE,
  key_hint     text NOT NULL,                 -- the last 4 characters, to tell keys apart
  created_by   uuid,                          -- admin id (Admin project)
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz
);

INSERT INTO job_sources (name, kind, identifier, config, terms_note, enabled, requires_review, interval_hours)
VALUES ('Bandana (browser extension)', 'extension', 'bandana-extension',
        '{"url": "https://www.bandana.com", "credit": "Job from Bandana"}', NULL, false, true, 24)
ON CONFLICT (kind, identifier) DO NOTHING;
