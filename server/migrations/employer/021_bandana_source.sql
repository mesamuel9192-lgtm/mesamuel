-- Bandana (bandana.com) hourly jobs through the agent-data API (https://agent-data.dev/catalog/bandana-com).
-- Bandana's administrator approved SkiledJob showing Bandana jobs and recommended this API (December 2026).
-- The collector reads AGENT_DATA_API_KEY from its environment; the key is never stored in the database.
-- Free plan: 1,000 calls every 30 days, so the collector spends at most BANDANA_DAILY_BUDGET (30) calls a day and
-- searches one area a day, in turn. Listings credit Bandana and link to each posting's own application page.
-- Admins can change the areas in Admin -> Job collection.

-- Search results a metered API was already asked about and that could not be imported (no application link,
-- expired, outside the US...), so their details are not paid for again.
CREATE TABLE IF NOT EXISTS collection_skipped (
  source_id           bigint NOT NULL REFERENCES job_sources (id) ON DELETE CASCADE,
  external_identifier text NOT NULL,
  reason              text,
  skipped_at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (source_id, external_identifier)
);

INSERT INTO job_sources (name, kind, identifier, terms_note, interval_hours, config) VALUES
  ('Bandana', 'authorized_api', 'bandana',
   'Bandana jobs through the agent-data API (agent-data.dev/catalog/bandana-com), with the approval of Bandana''s administrator, who recommended this API. Free plan (1,000 calls every 30 days): at most 30 calls a day. Each listing credits Bandana and links to the posting''s own application page; only a short summary is kept.',
   24,
   '{"url": "https://www.bandana.com", "credit": "Job from Bandana", "areasPerRun": 1, "areas": [
     {"name": "New York, NY",     "north": 40.92, "south": 40.55, "east": -73.70, "west": -74.15, "zoom": 10},
     {"name": "Los Angeles, CA",  "north": 34.25, "south": 33.85, "east": -118.10, "west": -118.55, "zoom": 10},
     {"name": "Chicago, IL",      "north": 42.05, "south": 41.70, "east": -87.52, "west": -87.90, "zoom": 10},
     {"name": "Houston, TX",      "north": 29.95, "south": 29.55, "east": -95.15, "west": -95.65, "zoom": 10},
     {"name": "Phoenix, AZ",      "north": 33.70, "south": 33.30, "east": -111.85, "west": -112.30, "zoom": 10},
     {"name": "Philadelphia, PA", "north": 40.10, "south": 39.87, "east": -74.95, "west": -75.28, "zoom": 10},
     {"name": "Dallas, TX",       "north": 33.00, "south": 32.62, "east": -96.60, "west": -97.00, "zoom": 10},
     {"name": "Miami, FL",        "north": 25.96, "south": 25.56, "east": -80.12, "west": -80.45, "zoom": 10},
     {"name": "Atlanta, GA",      "north": 33.90, "south": 33.64, "east": -84.28, "west": -84.55, "zoom": 10},
     {"name": "Seattle, WA",      "north": 47.74, "south": 47.49, "east": -122.24, "west": -122.44, "zoom": 10}
   ]}')
ON CONFLICT (kind, identifier) DO NOTHING;
