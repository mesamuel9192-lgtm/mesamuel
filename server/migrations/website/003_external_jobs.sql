-- Dishwashing jobs from other job sites, imported through a licensed job-search API (Adzuna; see
-- services/externalJobs.js). Kept apart from the jobs employers post here: they belong to no employer,
-- can't be applied to on this site (the link goes to the original ad) and never carry contact details.
CREATE TABLE external_jobs (
  id            bigserial PRIMARY KEY,
  source        text NOT NULL,
  source_id     text NOT NULL,
  care_category text NOT NULL DEFAULT 'dishwashing',
  title         text NOT NULL CHECK (char_length(title) <= 200),
  company       text CHECK (char_length(company) <= 200),
  snippet       text CHECK (char_length(snippet) <= 1000),
  location_label text,
  city          text,
  state         char(2),
  zip           char(5),
  lat           double precision NOT NULL,
  lng           double precision NOT NULL,
  pay_min       numeric(12,2),
  pay_max       numeric(12,2),
  pay_unit      text CHECK (pay_unit IN ('hour', 'year')),
  pay_estimated boolean NOT NULL DEFAULT false,
  employment_type text,
  url           text NOT NULL CHECK (url ~ '^https://'),
  posted_at     timestamptz,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at  timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz NOT NULL,
  hidden        boolean NOT NULL DEFAULT false,
  UNIQUE (source, source_id)
);
CREATE INDEX external_jobs_area_idx ON external_jobs (care_category, lat, lng) WHERE NOT hidden;
CREATE INDEX external_jobs_expires_idx ON external_jobs (expires_at);

-- One row per searched area (3-digit ZIP prefix), so each area is fetched at most every few hours.
CREATE TABLE external_job_fetches (
  area        text NOT NULL,
  source      text NOT NULL,
  zip         char(5) NOT NULL,
  fetched_at  timestamptz NOT NULL DEFAULT now(),
  last_wanted_at timestamptz NOT NULL DEFAULT now(),
  found       int NOT NULL DEFAULT 0,
  error       text,
  PRIMARY KEY (area, source)
);
