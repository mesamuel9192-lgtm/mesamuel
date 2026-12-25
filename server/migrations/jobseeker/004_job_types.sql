-- Special Job categories a job seeker is looking for (care types stay in care_categories). Chosen at sign-up,
-- editable in the profile. Slugs match the Employer project's job_categories (checked by the backend).
ALTER TABLE caregiver_profiles ADD COLUMN IF NOT EXISTS job_categories text[] NOT NULL DEFAULT '{}';
CREATE INDEX IF NOT EXISTS caregiver_profiles_job_categories_idx ON caregiver_profiles USING gin (job_categories);
