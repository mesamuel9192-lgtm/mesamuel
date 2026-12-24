-- Approximate map point of each visit (city level, from the hosting platform's location headers; no outside lookup).
-- Used by Admin → Location map. Kept for 90 days with the rest of site_events.
ALTER TABLE site_events ADD COLUMN lat double precision CHECK (lat BETWEEN -90 AND 90),
                        ADD COLUMN lng double precision CHECK (lng BETWEEN -180 AND 180);
CREATE INDEX site_events_visitor_at_idx ON site_events (visitor, at DESC);
