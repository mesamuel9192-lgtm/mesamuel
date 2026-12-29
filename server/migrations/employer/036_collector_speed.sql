-- The collector's duplicate checks read the whole jobs table for every listing (5 seconds each on the live database),
-- so one large source used a whole run and the other sources never got a turn.
--  * "Same title in the same city" joins jobs to their location: an index on jobs.location_id for open jobs.
--  * "Same original link" searches inside the link (ILIKE '%…%'): a trigram index answers that without a full read.
CREATE INDEX IF NOT EXISTS jobs_location_open_idx ON jobs (location_id) WHERE status IN ('published', 'pending_approval');

CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE INDEX IF NOT EXISTS jobs_original_url_trgm_idx ON jobs USING gin (original_job_url gin_trgm_ops)
  WHERE source_type = 'aggregated' AND original_job_url IS NOT NULL;
