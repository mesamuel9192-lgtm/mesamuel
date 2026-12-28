-- Careers application questions: why the person is looking, their salary expectation, their current work, and how
-- they heard about the job. Applications sent before this change have them empty.
ALTER TABLE company_applications
  ADD COLUMN IF NOT EXISTS why_new            text CHECK (length(why_new) <= 2000),
  ADD COLUMN IF NOT EXISTS salary_expectation text CHECK (length(salary_expectation) <= 120),
  ADD COLUMN IF NOT EXISTS current_work       text CHECK (length(current_work) <= 1000),
  ADD COLUMN IF NOT EXISTS heard_from         text CHECK (heard_from IN ('linkedin', 'skiledjob', 'search', 'referral', 'social', 'other'));
