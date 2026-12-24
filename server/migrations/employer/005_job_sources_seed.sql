-- Starting sources for the job collector. All are official, public job-board APIs that the companies publish so
-- their openings can be shown elsewhere, or (Jooble) a licensed API with a key issued to this site.
-- Admins can add, change or switch them off in Admin → Job collection.
INSERT INTO job_sources (name, kind, identifier, terms_note, interval_hours, config) VALUES
  ('sweetgreen', 'greenhouse', 'sweetgreen', 'Greenhouse Job Board API: public endpoint for showing the company''s open jobs (developers.greenhouse.io/job-board.html).', 24, '{"category": "restaurant-food-service"}'),
  ('Blank Street', 'greenhouse', 'blankstreet', 'Greenhouse Job Board API: public endpoint for showing the company''s open jobs.', 24, '{"category": "restaurant-food-service"}'),
  ('CookUnity', 'greenhouse', 'cookunity', 'Greenhouse Job Board API: public endpoint for showing the company''s open jobs.', 24, '{"category": "restaurant-food-service"}'),
  ('Honor', 'greenhouse', 'honor', 'Greenhouse Job Board API: public endpoint for showing the company''s open jobs.', 24, '{"category": "caregiving-healthcare"}'),
  ('PointClickCare', 'lever', 'pointclickcare', 'Lever Postings API: public endpoint for showing the company''s published postings (github.com/lever/postings-api).', 24, '{"category": "caregiving-healthcare"}'),
  ('Jooble', 'authorized_api', 'jooble', 'Jooble REST API with a key issued to Care Job Board (jooble.org/api/about); 100 requests a day.', 24,
   '{"keywords": ["dishwasher"], "zips": ["10001","90012","60614","77002","85004","19103","78205","92101","75201","95113","78701","32202","76102","43215","28202","94103","46204","98101","80202","20001","37203","73102","79901","02108","97204","89101","48226","38103","40202","21202","53202","87102","85701","93721","95814","64105","30303","33130","55401","70112"]}')
ON CONFLICT (kind, identifier) DO NOTHING;
