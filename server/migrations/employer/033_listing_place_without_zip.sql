-- Collected listings whose city has no ZIP code in our list (a neighbourhood like "Flatiron, NY" or a township like
-- "North Brunswick Township, NJ") are no longer dropped. They are saved without a location, held for review, with the
-- city and state as the listing wrote them. An admin chooses the ZIP code when approving; only then does the listing
-- get a location, go live and appear on the map.
ALTER TABLE jobs
  ADD COLUMN IF NOT EXISTS listed_city  text CHECK (length(listed_city) <= 120),
  ADD COLUMN IF NOT EXISTS listed_state char(2);
CREATE INDEX IF NOT EXISTS jobs_needs_place_idx ON jobs (created_at DESC) WHERE location_id IS NULL AND source_type = 'aggregated';
