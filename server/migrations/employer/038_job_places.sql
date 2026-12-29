-- More than one place for one listing: an imported listing whose town has two common ZIP codes (for example a township
-- whose area has two postal towns) is shown at each ZIP the admin chose. The first ZIP stays in jobs.location_id;
-- the others are here. Search finds the listing near any of them and shows the nearest one.
CREATE TABLE IF NOT EXISTS job_places (
  job_id      uuid NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  location_id bigint NOT NULL REFERENCES locations(id) ON DELETE CASCADE,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (job_id, location_id)
);
CREATE INDEX IF NOT EXISTS job_places_location_idx ON job_places (location_id);
