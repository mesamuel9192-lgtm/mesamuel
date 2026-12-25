-- SmartRecruiters as a job source: identifier = the company identifier from its public Posting API
-- (https://api.smartrecruiters.com/v1/companies/{companyIdentifier}/postings). One row per employer, so each
-- employer has its own run status, errors and backoff. No API key: only published, public postings are read.
ALTER TABLE job_sources DROP CONSTRAINT IF EXISTS job_sources_kind_check;
ALTER TABLE job_sources ADD CONSTRAINT job_sources_kind_check
  CHECK (kind IN ('greenhouse', 'lever', 'ashby', 'smartrecruiters', 'rss', 'authorized_api'));
