-- Where the work happens (Employer project): on site, hybrid or remote. Employers choose it for jobs posted here
-- (existing ones are on site, as every job so far was posted for a place). Collected jobs keep it empty unless the
-- listing says so: we never guess.
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS work_arrangement text CHECK (work_arrangement IN ('onsite', 'hybrid', 'remote'));
UPDATE jobs SET work_arrangement = 'onsite' WHERE work_arrangement IS NULL AND COALESCE(source_type, 'employer') = 'employer';
CREATE INDEX IF NOT EXISTS jobs_work_arrangement_idx ON jobs (work_arrangement) WHERE work_arrangement IS NOT NULL;
