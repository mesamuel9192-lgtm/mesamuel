-- Employers with US onsite jobs in the new job types (clinic staff and nurses, automotive and service technicians,
-- machinists, welders and other skilled trades, plumbers, accountants), each on its own public Greenhouse job board.
-- Every board was checked on 28 Dec 2026: it answered the public API and had matching US onsite openings.
-- These boards also list office and engineering jobs, so each source uses the Special Jobs screen (US, onsite, not
-- IT, in a job category) with its own pay limit ("payCap", $/hour) that fits skilled work. Admins can switch any of
-- them off in Admin -> Job collection. "skilledOnly" also skips engineering, research, intern and senior management
-- titles, which these boards list too but which are not what SkiledJob is for.
INSERT INTO job_sources (name, kind, identifier, terms_note, interval_hours, config)
SELECT v.name, 'greenhouse', v.identifier,
       'Greenhouse Job Board API: public endpoint for showing the company''s open jobs (developers.greenhouse.io/job-board.html). Each listing links back to the employer''s own posting and apply page; SkiledJob does not take applications. Remove the source if the employer objects to reuse.',
       24, jsonb_build_object('company', v.name, 'specialOnly', true, 'skilledOnly', true, 'payCap', v.cap)
  FROM (VALUES
    ('One Medical', 'onemedical', 60),
    ('Carvana', 'carvana', 45),
    ('Lucid Motors', 'lucidmotors', 45),
    ('SpaceX', 'spacex', 45),
    ('Relativity Space', 'relativity', 45),
    ('Roofstock', 'roofstock', 45)
  ) AS v(name, identifier, cap)
ON CONFLICT (kind, identifier) DO NOTHING;
