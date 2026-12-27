-- Bandana jobs sent by the SkiledJob browser extension (POST /api/ingest/jobs, server/src/routes/ingest.js).
-- Separate from the Bandana search API source (021): each has its own permission note, switch and history.
-- The source starts switched off and without a permission note. An admin writes the note and switches it on in
-- Admin -> Job collection -> Sources; until then every upload is refused.
ALTER TABLE job_sources DROP CONSTRAINT IF EXISTS job_sources_kind_check;
ALTER TABLE job_sources ADD CONSTRAINT job_sources_kind_check
  CHECK (kind IN ('greenhouse', 'lever', 'ashby', 'smartrecruiters', 'rss', 'authorized_api', 'remoteok', 'arbeitnow', 'xml_feed', 'browser_extension'));

-- summaryOnly: save a short summary of each description, as the Bandana API source does. Set it to false only if
-- Bandana agreed to the full text being shown.
INSERT INTO job_sources (name, kind, identifier, config, terms_note, enabled, requires_review, interval_hours)
VALUES ('Bandana (browser extension)', 'browser_extension', 'bandana',
        '{"url": "https://bandana.com", "credit": "Job from Bandana", "summaryOnly": true}', NULL, false, true, 24)
ON CONFLICT (kind, identifier) DO NOTHING;

-- One upload key per source. Only its SHA-256 is kept; the key itself is shown once, when an admin makes it.
CREATE TABLE IF NOT EXISTS ingest_keys (
  source_id    bigint PRIMARY KEY REFERENCES job_sources (id) ON DELETE CASCADE,
  key_hash     text NOT NULL UNIQUE,
  created_by   uuid,                             -- admin id (Admin project)
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz
);
