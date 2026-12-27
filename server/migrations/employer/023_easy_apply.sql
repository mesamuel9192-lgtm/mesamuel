-- Easy Apply (Employer project). Jobs posted on SkiledJob can take applications here; the employer can switch that
-- off per job (then job seekers message the employer instead). Employers may add screening questions. Each application
-- keeps a copy of what was sent: the profile details, the answers, and a saved copy of the resume (in the Job Seeker
-- project's storage), so later profile edits never change a submitted application.

ALTER TABLE jobs ADD COLUMN IF NOT EXISTS easy_apply boolean NOT NULL DEFAULT true;

CREATE TABLE IF NOT EXISTS job_questions (
  id         bigserial PRIMARY KEY,
  job_id     uuid NOT NULL REFERENCES jobs (id) ON DELETE CASCADE,
  position   smallint NOT NULL DEFAULT 0,
  question   text NOT NULL CHECK (length(question) BETWEEN 3 AND 300),
  kind       text NOT NULL CHECK (kind IN ('text', 'yes_no', 'choice', 'salary', 'availability', 'work_authorization')),
  options    text[] NOT NULL DEFAULT '{}',
  required   boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (kind <> 'choice' OR cardinality(options) BETWEEN 2 AND 10)
);
CREATE INDEX IF NOT EXISTS job_questions_job_idx ON job_questions (job_id, position);

ALTER TABLE applications
  ADD COLUMN IF NOT EXISTS reference        text,
  ADD COLUMN IF NOT EXISTS source           text NOT NULL DEFAULT 'easy_apply' CHECK (source IN ('easy_apply', 'invitation')),
  ADD COLUMN IF NOT EXISTS answers          jsonb NOT NULL DEFAULT '[]',   -- [{questionId, question, kind, answer}] as asked and answered
  ADD COLUMN IF NOT EXISTS profile_snapshot jsonb,                         -- the candidate's details when they applied
  ADD COLUMN IF NOT EXISTS resume_file_id   uuid,                          -- Job Seeker project files.id (kind 'application'): a saved copy
  ADD COLUMN IF NOT EXISTS resume_name      text,
  ADD COLUMN IF NOT EXISTS resume_link      text;                          -- or the resume link the candidate uses
CREATE UNIQUE INDEX IF NOT EXISTS applications_reference_idx ON applications (reference) WHERE reference IS NOT NULL;

-- Private notes: only the employer who owns the job sees them.
CREATE TABLE IF NOT EXISTS application_notes (
  id             bigserial PRIMARY KEY,
  application_id uuid NOT NULL REFERENCES applications (id) ON DELETE CASCADE,
  employer_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  body           text NOT NULL CHECK (length(body) BETWEEN 1 AND 2000),
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS application_notes_app_idx ON application_notes (application_id, created_at);

-- Interview invitations: a meeting link for video interviews, an address for in-person ones.
ALTER TABLE interviews
  ADD COLUMN IF NOT EXISTS meeting_link  text CHECK (meeting_link IS NULL OR (meeting_link LIKE 'https://%' AND length(meeting_link) <= 500)),
  ADD COLUMN IF NOT EXISTS location_text text CHECK (location_text IS NULL OR length(location_text) <= 300);
