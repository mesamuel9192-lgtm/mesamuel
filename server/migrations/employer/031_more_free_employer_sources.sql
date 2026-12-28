-- More employers with local, onsite US jobs, each on its own free, public job board (no key, no cost).
-- Every board was checked on 28 Dec 2026: it answered the public API and had US onsite openings that fit a job
-- category (warehouse and food production, restaurants, retail stores, preschools and daycare, production and
-- recycling plants, lab sample receiving, rental-car fleet work, senior-care nursing).
-- These boards also list office, engineering and leadership jobs, so each source uses the Special Jobs screen
-- (US, onsite, not IT, in a job category, pay up to "payCap" $/hour) and "skilledOnly" (skips engineering,
-- research, intern and senior leadership titles). Admins can switch any of them off in Admin -> Job collection.
-- A board the collector already found by itself (discovery) keeps its on/off state; only its screen settings change.
INSERT INTO job_sources (name, kind, identifier, terms_note, interval_hours, config)
SELECT v.name, 'greenhouse', v.identifier,
       'Greenhouse Job Board API: public endpoint for showing the company''s open jobs (developers.greenhouse.io/job-board.html). Each listing links back to the employer''s own posting and apply page; SkiledJob does not take applications. Remove the source if the employer objects to reuse.',
       24, jsonb_build_object('company', v.name, 'specialOnly', true, 'skilledOnly', true, 'payCap', v.cap)
  FROM (VALUES
    ('Misfits Market', 'misfitsmarket', 30),           -- warehouse: forklift, pickers, packers
    ('HelloFresh', 'hellofresh', 35),                   -- food production, sanitation, maintenance technicians
    ('Dig', 'digrestaurants', 30),                      -- restaurant kitchens
    ('Reformation', 'reformation', 30),                 -- retail stores
    ('Alo Yoga', 'aloyoga', 30),                        -- retail stores
    ('Everlane', 'everlane', 30),                       -- retail stores
    ('Guidepost Montessori', 'guidepostmontessori', 30),-- preschool and daycare teachers
    ('Wonderschool', 'wonderschool', 30),               -- preschool and daycare substitute teachers
    ('Formlabs', 'formlabs', 40),                       -- production associates and technicians
    ('Redwood Materials', 'redwoodmaterials', 45),      -- battery recycling plant operators and technicians
    ('Bluestone Physician Services', 'bluestone', 60)   -- senior-care nurses and clinic staff
  ) AS v(name, identifier, cap)
ON CONFLICT (kind, identifier) DO UPDATE SET config = job_sources.config || EXCLUDED.config, updated_at = now();

INSERT INTO job_sources (name, kind, identifier, terms_note, interval_hours, config)
SELECT v.name, 'smartrecruiters', v.identifier,
       'SmartRecruiters public Posting API (api.smartrecruiters.com/v1/companies/{id}/postings): published, public postings only, no key. Each listing links back to the employer''s own posting and apply page; SkiledJob does not take applications. Remove the source if the employer objects to reuse.',
       24, jsonb_build_object('company', v.name, 'skilledOnly', true, 'payCap', v.cap)
  FROM (VALUES
    ('Eurofins', 'Eurofins', 35),                       -- lab sample receiving technicians, warehouse and shipping
    ('Sixt', 'Sixt', 30)                                -- rental-car fleet technicians and counter staff
  ) AS v(name, identifier, cap)
ON CONFLICT (kind, identifier) DO UPDATE SET config = job_sources.config || EXCLUDED.config, updated_at = now();
