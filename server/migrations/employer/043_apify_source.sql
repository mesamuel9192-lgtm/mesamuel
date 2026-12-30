-- Company career-site jobs through Apify: the "ATS Jobs Scraper" Actor by StoreSignal
-- (https://apify.com/storesignal/ats-jobs-scraper), read by collector/collector/sources/apify.py.
-- The Actor reads the official public job-board APIs and feeds of 12 applicant tracking systems; no login, browser or
-- proxy. The collector reads APIFY_API_TOKEN from its environment; the token is never stored in the database.
-- The Actor is paid per job ($0.001 a job, plus $0.30 for a run that scans more than 500 of its bundled boards), so
-- every run starts with a spending limit (config maxChargeUsd) and a job limit (config maxJobs).
-- The source starts switched OFF: add the APIFY_API_TOKEN secret, then switch it on in Admin -> Job collection.

-- The Apify run a source started and has not imported yet. A full scan can take 30 to 40 minutes, longer than one
-- collector run waits, so the next collector run picks the run up here instead of starting (and paying for) another.
CREATE TABLE IF NOT EXISTS apify_runs (
  source_id   bigint PRIMARY KEY REFERENCES job_sources (id) ON DELETE CASCADE,
  run_id      text NOT NULL CHECK (length(run_id) BETWEEN 1 AND 100),
  dataset_id  text CHECK (dataset_id IS NULL OR length(dataset_id) BETWEEN 1 AND 100),
  started_at  timestamptz NOT NULL DEFAULT now()
);

-- Greenhouse, Lever, Ashby and SmartRecruiters boards are already collected for free by their own sources, so this
-- source searches the other eight systems, for the kinds of work this site lists. Special Jobs only.
INSERT INTO job_sources (name, kind, identifier, config, terms_note, enabled, requires_review, interval_hours) VALUES
  ('Apify: ATS Jobs Scraper', 'authorized_api', 'apify',
   '{"searchAllBoards": true,
     "boardSystems": ["workable", "recruitee", "personio", "teamtailor", "bamboohr", "breezy", "pinpoint", "rippling"],
     "keywords": ["caregiver", "care aide", "home health", "nursing assistant", "cna", "personal care", "dietary aide",
                  "dishwasher", "cook", "kitchen", "housekeeper", "janitor", "custodian", "cleaner", "driver",
                  "warehouse", "cashier", "barista", "laundry"],
     "maxJobsPerCompany": 25, "maxJobs": 2000, "maxChargeUsd": 2.5, "waitMinutes": 10, "checkAgainMinutes": 30,
     "specialOnly": true, "url": "https://apify.com/storesignal/ats-jobs-scraper"}',
   'Apify ATS Jobs Scraper (StoreSignal): reads the official public job-board APIs and feeds that Workable, Recruitee, Personio, Teamtailor, BambooHR, Breezy HR, Pinpoint and Rippling publish so companies can list their jobs on other job sites. No login or scraping of web pages. Each listing links to the employer''s own posting and application page. Board directory: StoreSignal ATS job boards, CC BY 4.0.',
   false, false, 24)
ON CONFLICT (kind, identifier) DO NOTHING;
