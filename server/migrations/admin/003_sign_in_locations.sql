-- Approximate location of each registration / sign-in (city level, from the hosting platform's location headers),
-- and the map point the IP intelligence provider gives. Shown in Admin → Location map. Approximate only.
ALTER TABLE ip_history ADD COLUMN country text, ADD COLUMN region text, ADD COLUMN city text,
                       ADD COLUMN lat double precision CHECK (lat BETWEEN -90 AND 90),
                       ADD COLUMN lng double precision CHECK (lng BETWEEN -180 AND 180);
ALTER TABLE ip_intel ADD COLUMN lat double precision CHECK (lat BETWEEN -90 AND 90),
                     ADD COLUMN lng double precision CHECK (lng BETWEEN -180 AND 180);
CREATE INDEX ip_history_admin_idx ON ip_history (admin_id, created_at DESC) WHERE admin_id IS NOT NULL;
