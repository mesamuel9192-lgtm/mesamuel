-- Jobs uploaded by the "Adzuna Job Fetcher" browser extension (extension/adzuna-job-fetcher), through the same upload
-- API as the Bandana extension (022_extension_uploads.sql).
-- The source starts switched off and holds every job for review: an admin writes why collecting is permitted,
-- switches it on and presses "Connect the extension" in Admin -> Job collection -> Sources.
INSERT INTO job_sources (name, kind, identifier, config, terms_note, enabled, requires_review, interval_hours)
VALUES ('Adzuna (browser extension)', 'extension', 'adzuna-extension',
        '{"url": "https://www.adzuna.com", "credit": "Job from Adzuna"}', NULL, false, true, 24)
ON CONFLICT (kind, identifier) DO NOTHING;
