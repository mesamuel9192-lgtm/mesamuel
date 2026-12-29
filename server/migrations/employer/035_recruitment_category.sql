-- New category: Recruitment & Talent Acquisition (18 in all). Recruiting jobs move here from Professional & Business
-- Services, which keeps human resources. Keywords are specific job titles only ("recruiter", "talent acquisition"),
-- never plain "recruiting" or "staffing", so an ad that says "we are recruiting dishwashers" or "staffing agency" stays
-- in its own category.
INSERT INTO job_categories (slug, name, sort, care_categories, keywords, job_types) VALUES
  ('recruitment-talent-acquisition', 'Recruitment & Talent Acquisition', 127, '{}',
   '{recruiter,technical recruiter,corporate recruiter,healthcare recruiter,recruiting coordinator,recruiting manager,recruitment consultant,recruitment coordinator,recruitment specialist,talent acquisition,talent sourcer,sourcer,sourcing specialist,headhunter,staffing specialist,staffing coordinator,staffing consultant,hiring coordinator}',
   '[{"title": "Recruiter", "work": "Find people for open jobs and guide them through hiring", "search": "recruiter"},
     {"title": "Technical Recruiter", "work": "Hire engineers and other technical staff", "search": "technical recruiter"},
     {"title": "Talent Acquisition Specialist", "work": "Plan and run hiring for a company", "search": "talent acquisition"},
     {"title": "Recruiting Coordinator", "work": "Schedule interviews and keep candidates informed", "search": "recruiting coordinator"},
     {"title": "Talent Sourcer", "work": "Search for people who could fit open roles", "search": "sourcer"},
     {"title": "Staffing Specialist", "work": "Place workers in jobs with client companies", "search": "staffing specialist"},
     {"title": "Recruitment Consultant", "work": "Fill jobs for client companies at an agency", "search": "recruitment consultant"},
     {"title": "Talent Acquisition Manager", "work": "Lead a hiring team and its plans", "search": "talent acquisition manager"}]'::jsonb)
ON CONFLICT (slug) DO NOTHING;

UPDATE job_categories SET
  keywords = ARRAY(SELECT k FROM unnest(keywords) k WHERE k NOT IN ('recruiter')),
  updated_at = now()
WHERE slug = 'professional-business-services';

-- Jobs already filed there with a recruiting title follow the category. Nothing else about them changes.
UPDATE jobs SET category = 'recruitment-talent-acquisition', updated_at = now()
WHERE category IN ('professional-business-services', 'office-administrative')
  AND title ~* '(recruit|talent acquisition|talent sourcer|\msourcer\M|headhunt|staffing (specialist|coordinator|consultant))';
