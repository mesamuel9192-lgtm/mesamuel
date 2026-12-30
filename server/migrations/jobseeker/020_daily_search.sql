-- Job seekers get a number of free job searches a day (services/searchRules.js). One row per member, day (UTC)
-- and distinct search; paging, sorting or loading the map of the same search adds nothing. Kept for 7 days.
CREATE TABLE IF NOT EXISTS search_usage (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day date NOT NULL,
  query_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, day, query_hash)
);
