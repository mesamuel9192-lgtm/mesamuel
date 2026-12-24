-- A location can also be a point the member placed on the map themselves ("manual"), next to the ZIP centre
-- ("zip") and a device location ("device"). The exact point is private and only used for distances; others
-- only ever see the ZIP centre (public_lat/public_lng).
ALTER TABLE locations DROP CONSTRAINT IF EXISTS locations_precision_check;
ALTER TABLE locations ADD CONSTRAINT locations_precision_check CHECK (precision IN ('zip', 'device', 'manual'));
