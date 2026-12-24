-- Requests made to each job-search API per day (UTC), so a free daily limit (Jooble: 100 a day) is never passed.
CREATE TABLE external_api_usage (
  source   text NOT NULL,
  day      date NOT NULL,
  requests int NOT NULL DEFAULT 0,
  PRIMARY KEY (source, day)
);
