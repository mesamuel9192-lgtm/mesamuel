-- Three more kinds of company job board, each read from the vendor's own documented public feed (no key):
--   workable   https://www.workable.com/api/accounts/{subdomain}?details=true   (help.workable.com/hc/en-us/articles/115012771647)
--   teamtailor https://{company}.teamtailor.com/jobs.rss                       (support.teamtailor.com, "RSS feed how-to guide")
--   pinpoint   https://{company}.pinpointhq.com/postings.json                  (developers.pinpointhq.com/docs/jobs-json-endpoint)
-- Only US jobs are kept, and every listing links back to the employer's own posting, where people apply.

ALTER TABLE job_sources DROP CONSTRAINT IF EXISTS job_sources_kind_check;
ALTER TABLE job_sources ADD CONSTRAINT job_sources_kind_check
  CHECK (kind IN ('greenhouse', 'lever', 'ashby', 'smartrecruiters', 'workable', 'teamtailor', 'pinpoint',
                  'rss', 'authorized_api', 'remoteok', 'arbeitnow', 'xml_feed', 'extension'));
