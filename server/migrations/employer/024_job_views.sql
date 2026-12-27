-- Job views for the employer's hiring analytics (Employer project). One row per signed-in member per job per day,
-- so reloading a page is not counted twice. The job's own employer is never counted. No IP addresses are kept.
CREATE TABLE IF NOT EXISTS job_views (
  job_id    uuid NOT NULL REFERENCES jobs (id) ON DELETE CASCADE,
  viewer_id uuid NOT NULL,
  day       date NOT NULL DEFAULT current_date,
  PRIMARY KEY (job_id, viewer_id, day)
);
CREATE INDEX IF NOT EXISTS job_views_day_idx ON job_views (job_id, day);
