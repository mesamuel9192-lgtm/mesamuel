-- More employers with local, onsite US jobs (restaurants, hotels, stores, clinics, senior living, security, building
-- services, warehouses, auto service, factories), each on its own public job board. Every board was checked on
-- 27 Dec 2026: it answered the public API, and most of its open jobs were onsite in the US. One source per employer,
-- so each has its own run status and errors; admins can switch any of them off in Admin -> Job collection. The
-- collector still keeps only Special Jobs (onsite, US, non-IT, pay up to $25/hour) and skips jobs outside the US.

INSERT INTO job_sources (name, kind, identifier, terms_note, interval_hours, config)
SELECT v.name, 'greenhouse', v.identifier,
       'Greenhouse Job Board API: public endpoint for showing the company''s open jobs (developers.greenhouse.io/job-board.html). Each listing links back to the employer''s own posting and apply page; SkiledJob does not take applications. Remove the source if the employer objects to reuse.',
       24, jsonb_build_object('company', v.name)
  FROM (VALUES
    ('Faherty', 'fahertybrand'),
    ('Mejuri', 'mejuri'),
    ('Hill House Home', 'hillhousehome'),
    ('COTE Las Vegas', 'cotevegas'),
    ('Naked Farmer', 'nakedfarmer'),
    ('Method Co.', 'methodco'),
    ('TooJay''s Deli', 'toojaysdeli'),
    ('Convene', 'convene'),
    ('Odeko', 'odeko'),
    ('Centrum Health', 'centrumhealth'),
    ('West Cancer Center', 'westcancercenter'),
    ('Praxis Health', 'praxis-health'),
    ('Sensei Wellness', 'sensei'),
    ('The Scion Group', 'thesciongroupllc'),
    ('Titan Security Group', 'tsg'),
    ('MidPen Housing', 'midpenhousing'),
    ('GOAT Group', 'goatgroup')
  ) AS v(name, identifier)
ON CONFLICT (kind, identifier) DO NOTHING;

INSERT INTO job_sources (name, kind, identifier, terms_note, interval_hours, config)
SELECT v.name, 'lever', v.identifier,
       'Lever Postings API: public endpoint for showing the company''s published postings (github.com/lever/postings-api). Each listing links back to the employer''s own posting and apply page; SkiledJob does not take applications. Remove the source if the employer objects to reuse.',
       24, jsonb_build_object('company', v.name)
  FROM (VALUES
    ('Blue Bottle Coffee', 'bluebottlecoffee'),
    ('Richards Building Supply', 'richards-supply'),
    ('Giving Home Health Care', 'givinghhc'),
    ('Murgado Automotive Group', 'murgadoautomotive'),
    ('Fix Group', 'FixGroup'),
    ('Buckeye Corrugated', 'bcipkg'),
    ('GTI Fabrication', 'gtifabrication'),
    ('ABM Industries', 'ableserve'),
    ('B.F. Saul Hospitality', 'bfsaulhotels'),
    ('Level99', 'level99'),
    ('Spring Oak Senior Living', 'springoakliving'),
    ('Dream Golf (Bandon Dunes)', 'dreamgolf'),
    ('Fixins Soul Kitchen', 'fixinssoulkitchen'),
    ('Network Connex', 'networkconnex')
  ) AS v(name, identifier)
ON CONFLICT (kind, identifier) DO NOTHING;

INSERT INTO job_sources (name, kind, identifier, terms_note, interval_hours, config)
SELECT v.name, 'smartrecruiters', v.identifier,
       'SmartRecruiters public Posting API (api.smartrecruiters.com/v1/companies/{id}/postings): published, public postings only, no key. Each listing links back to the employer''s own posting and apply page; SkiledJob does not take applications. Remove the source if the employer objects to reuse.',
       24, jsonb_build_object('company', v.name)
  FROM (VALUES
    ('Wendy''s (Tri-Cities Restaurant Group)', 'Tri-CitiesRestaurantGroup'),
    ('Lee''s Sandwiches', 'LeesSandwiches1'),
    ('Rexel', 'REXEL1'),
    ('National Vision', 'NationalVision1'),
    ('Guardian Eagle Security', 'GuardianEagleSecurityInc'),
    ('Guardian Guard Services', 'GuardianGuardServices')
  ) AS v(name, identifier)
ON CONFLICT (kind, identifier) DO NOTHING;

-- Show the new Greenhouse and Lever employers in Admin -> Job collection -> Companies, as 013 did for the first ones.
INSERT INTO companies (company_name, greenhouse_board_token, source_type, check_status, greenhouse_source_id, is_active)
SELECT coalesce(config->>'company', name), identifier, 'manual', 'valid', id, enabled FROM job_sources
 WHERE kind = 'greenhouse' AND identifier ~ '^[A-Za-z0-9_-]{2,80}$'
   AND id NOT IN (SELECT greenhouse_source_id FROM companies WHERE greenhouse_source_id IS NOT NULL)
ON CONFLICT DO NOTHING;
INSERT INTO companies (company_name, lever_site_identifier, source_type, check_status, lever_source_id, is_active)
SELECT coalesce(config->>'company', name), identifier, 'manual', 'valid', id, enabled FROM job_sources
 WHERE kind = 'lever' AND identifier ~ '^[A-Za-z0-9_-]{2,80}$'
   AND id NOT IN (SELECT lever_source_id FROM companies WHERE lever_source_id IS NOT NULL)
ON CONFLICT DO NOTHING;
