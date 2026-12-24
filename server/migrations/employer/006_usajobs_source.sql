-- USAJOBS: the US federal government's official job board, through its public Search API (developer.usajobs.gov).
-- The collector reads USAJOBS_API_KEY from its environment; the key is never stored in the database.
-- Keywords cover the care, food-service and cleaning work this site is about. Admins can change them in Admin → Job collection.
INSERT INTO job_sources (name, kind, identifier, terms_note, interval_hours, config) VALUES
  ('USAJOBS', 'authorized_api', 'usajobs',
   'USAJOBS Search API: official public federal job announcements, free API key issued to Care Job Board (developer.usajobs.gov). Only announcements open to the public.',
   24,
   '{"keywords": ["nursing assistant", "home health aide", "medical support assistant", "food service worker", "cook", "housekeeping aid", "custodial worker", "laundry worker", "child care"]}')
ON CONFLICT (kind, identifier) DO NOTHING;
