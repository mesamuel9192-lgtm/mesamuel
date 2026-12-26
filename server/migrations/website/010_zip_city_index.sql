-- City and state look-ups (the CareJobs.Now feed gives a city and state for each job; its place on the map is
-- the most central ZIP code of that city).
CREATE INDEX IF NOT EXISTS zip_codes_state_city_idx ON zip_codes (state, lower(city));
