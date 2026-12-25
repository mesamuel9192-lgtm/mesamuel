-- SmartRecruiters employers with onsite, entry-level US jobs (public Posting API, no key). One source per employer,
-- so each has its own run status and errors. Chosen by the Super Admin; admins can switch any of them off in
-- Admin → Job collection. The collector keeps only Special Jobs from these (onsite, non-IT, pay up to $25/hour;
-- jobs without pay are kept and listed apart).
INSERT INTO job_sources (name, kind, identifier, terms_note, interval_hours, config)
SELECT v.name, 'smartrecruiters', v.identifier,
       'SmartRecruiters public Posting API (api.smartrecruiters.com/v1/companies/{id}/postings): published, public postings only, no key. Each listing links back to the employer''s own posting and apply page; SkiledJob does not take applications. Remove the source if the employer objects to reuse.',
       24, jsonb_build_object('company', v.name)
  FROM (VALUES
    ('Domino''s', 'Dominos'),
    ('Primark', 'Primark'),
    ('Continental (BestDrive)', 'Continental'),
    ('Avery Dennison', 'AveryDennison'),
    ('Bosch', 'BoschGroup'),
    ('Equinox', 'Equinox')
  ) AS v(name, identifier)
ON CONFLICT (kind, identifier) DO NOTHING;
