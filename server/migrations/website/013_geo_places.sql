-- Populated places in the United States (cities, towns, townships, neighbourhoods) with their centre point, from the
-- GeoNames gazetteer (CC BY 4.0, like zip_codes). Used to find a listing's ZIP code when its city name is not a postal
-- city in zip_codes ("Centennial, CO", "Flatiron, NY", "North Brunswick Township, NJ"): the ZIP nearest the place's
-- centre is its default ZIP. Reference data, loaded with: npm run places
CREATE TABLE IF NOT EXISTS geo_places (
  id          bigint PRIMARY KEY,           -- GeoNames id
  name        text NOT NULL,
  ascii_name  text NOT NULL,
  state       char(2) NOT NULL,
  feature     text NOT NULL,                -- GeoNames feature code: PPL, PPLA2, PPLX (a section of a city), ...
  population  integer NOT NULL DEFAULT 0,
  lat         double precision NOT NULL,
  lng         double precision NOT NULL
);
CREATE INDEX IF NOT EXISTS geo_places_name_idx ON geo_places (state, lower(name));
CREATE INDEX IF NOT EXISTS geo_places_ascii_idx ON geo_places (state, lower(ascii_name));
CREATE INDEX IF NOT EXISTS zip_codes_state_point_idx ON zip_codes (state, lat, lng);
