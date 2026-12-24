-- Restaurants, cafés and fast-food places across the US, from the Overture Maps Foundation's open places data
-- (CDLA-Permissive-2.0). Loaded in bulk by `npm run import-restaurants` (scripts/import-restaurants.js), which
-- replaces one state's rows at a time. Public business details only (name, address, phone, website) so job
-- seekers can find places that may need dishwashers. They are NOT job openings: only employers who post a job
-- here have positions. Kept narrow on purpose (no primary-key index either: nothing looks rows up by id) so about
-- 1.1 million rows fit the project's free database.
CREATE TABLE restaurants (
  id       integer GENERATED ALWAYS AS IDENTITY,
  name     text NOT NULL CHECK (char_length(name) <= 200),
  kind     text NOT NULL CHECK (kind IN ('restaurant', 'fast_food', 'cafe')),
  cuisine  text CHECK (char_length(cuisine) <= 80),
  street   text CHECK (char_length(street) <= 200),
  city     text CHECK (char_length(city) <= 100),
  state    text NOT NULL CHECK (char_length(state) <= 2),
  zip      text CHECK (char_length(zip) <= 5),
  phone    text CHECK (char_length(phone) <= 40),
  website  text CHECK (char_length(website) <= 300),
  lat      real NOT NULL,
  lng      real NOT NULL
);
CREATE INDEX restaurants_geo_idx ON restaurants (lat, lng);
