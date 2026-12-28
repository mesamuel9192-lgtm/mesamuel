-- Applications for SkiledJob's own open jobs, sent on the company site's Careers page (com.skiledjob.com/careers).
-- People apply there without a SkiledJob account. Kept in the Admin project, like company_messages: they are about
-- hiring for the company itself, not the job board. Only Super Admins read them (Admin → Job applications at SkiledJob).
-- job_id points at the job in the Employer project (no foreign key across projects); job_title keeps the title it had.
CREATE TABLE company_applications (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  created_at    timestamptz NOT NULL DEFAULT now(),
  job_id        uuid NOT NULL,
  job_title     text NOT NULL CHECK (length(job_title) <= 200),
  first_name    text NOT NULL CHECK (length(first_name) BETWEEN 1 AND 60),
  last_name     text NOT NULL CHECK (length(last_name) BETWEEN 1 AND 60),
  email         text NOT NULL CHECK (length(email) BETWEEN 3 AND 254),
  phone         text CHECK (length(phone) <= 40),
  linkedin_url  text CHECK (length(linkedin_url) <= 300),
  resume_name   text CHECK (length(resume_name) <= 200),
  resume_size   integer,
  ip            inet,
  user_agent    text CHECK (length(user_agent) <= 300),
  status        text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'reviewing', 'interview', 'hired', 'rejected', 'archived')),
  handled_by    uuid REFERENCES admin_users (id) ON DELETE SET NULL,
  handled_at    timestamptz
);
CREATE INDEX company_applications_status_idx ON company_applications (status, created_at DESC);
CREATE INDEX company_applications_ip_idx ON company_applications (ip, created_at DESC);
CREATE UNIQUE INDEX company_applications_once_idx ON company_applications (job_id, lower(email));

-- The resume PDF itself, apart from the list so listing applications never loads files. The Admin project has no file
-- storage of its own, so the PDF (at most the upload limit, 4 MB on the live site) is kept here.
CREATE TABLE company_application_files (
  application_id bigint PRIMARY KEY REFERENCES company_applications (id) ON DELETE CASCADE,
  mime           text NOT NULL CHECK (mime = 'application/pdf'),
  data           bytea NOT NULL
);
