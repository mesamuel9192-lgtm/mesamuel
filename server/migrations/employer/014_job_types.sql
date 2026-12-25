-- Job types chosen at sign-up, and Special jobs posted by employers.
--  * employer_profiles: the kinds of jobs the employer plans to post (care types and Special Job categories).
--  * A direct employer job is either a Care job (care_category = a care type; its category follows from the type, as
--    before) or a Special job (care_category = 'other' and an explicit category). The trigger now keeps an explicit
--    category when the care type does not map to one.
ALTER TABLE employer_profiles
  ADD COLUMN IF NOT EXISTS care_categories text[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS job_categories  text[] NOT NULL DEFAULT '{}';

CREATE OR REPLACE FUNCTION jobs_employer_category() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.source_type = 'employer' THEN
    NEW.category := coalesce((SELECT slug FROM job_categories WHERE NEW.care_category = ANY (care_categories) ORDER BY sort LIMIT 1), NEW.category);
    NEW.posted_at := coalesce(NEW.published_at, NEW.posted_at);
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS jobs_employer_category ON jobs;
CREATE TRIGGER jobs_employer_category BEFORE INSERT OR UPDATE OF care_category, category, published_at ON jobs
  FOR EACH ROW EXECUTE FUNCTION jobs_employer_category();

-- Who posted a job when it was not the employer themselves (an admin posting on the employer's behalf).
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS posted_by_admin uuid;   -- admin id (Admin project); NULL = the employer
