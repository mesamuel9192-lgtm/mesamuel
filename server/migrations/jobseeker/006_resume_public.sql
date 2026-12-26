-- The job seeker can make their resume (link and resume PDFs) public to signed-in employers.
-- Off by default: until then only employers they applied to or who invited them can see it.
ALTER TABLE caregiver_profiles ADD COLUMN IF NOT EXISTS resume_public boolean NOT NULL DEFAULT false;
