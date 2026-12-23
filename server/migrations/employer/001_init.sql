-- EMPLOYER project: employers and families, their jobs, and everything that hangs off a job
-- (applications, invitations, interviews, conversations, reviews).
-- Columns named caregiver_id point to jobseeker.users.id (another project): the backend checks them.
CREATE SCHEMA IF NOT EXISTS extensions;
CREATE EXTENSION IF NOT EXISTS postgis WITH SCHEMA extensions;
CREATE EXTENSION IF NOT EXISTS citext WITH SCHEMA extensions;

CREATE TYPE user_status AS ENUM ('active', 'suspended', 'banned');
CREATE TYPE contact_method AS ENUM ('email', 'phone', 'both');
CREATE TYPE member_role AS ENUM ('caregiver', 'employer');
CREATE TYPE job_status AS ENUM ('draft', 'pending_approval', 'published', 'paused', 'filled', 'expired', 'rejected');
CREATE TYPE application_status AS ENUM ('submitted', 'under_review', 'shortlisted', 'interview_requested', 'interview_scheduled', 'accepted', 'rejected', 'withdrawn');
CREATE TYPE invitation_status AS ENUM ('sent', 'viewed', 'accepted', 'declined', 'expired');
CREATE TYPE interview_status AS ENUM ('requested', 'scheduled', 'reschedule_requested', 'declined', 'cancelled', 'completed');

-- Job and employer places. public_* is the ZIP centre, the only point shown to others.
CREATE TABLE locations (
  id          bigserial PRIMARY KEY,
  zip         char(5) NOT NULL,
  city        text NOT NULL,
  state       char(2) NOT NULL,
  lat         double precision NOT NULL,
  lng         double precision NOT NULL,
  geog        geography(Point, 4326) NOT NULL,
  public_lat  double precision NOT NULL,
  public_lng  double precision NOT NULL,
  public_geog geography(Point, 4326) NOT NULL,
  precision   text NOT NULL CHECK (precision IN ('zip', 'device')),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX locations_public_geog_idx ON locations USING gist (public_geog);

CREATE TABLE users (
  id                   uuid PRIMARY KEY,               -- same id as admin.accounts.id
  first_name           text NOT NULL,
  last_name            text NOT NULL,
  email                citext NOT NULL UNIQUE,
  phone                text UNIQUE,
  password_hash        text NOT NULL,
  email_verified_at    timestamptz,
  phone_verified_at    timestamptz,
  preferred_contact    contact_method NOT NULL DEFAULT 'email',
  best_time_to_contact text,
  additional_contact   text,
  show_email           boolean NOT NULL DEFAULT false,
  show_phone           boolean NOT NULL DEFAULT false,
  status               user_status NOT NULL DEFAULT 'active',
  status_reason        text,
  failed_logins        int NOT NULL DEFAULT 0,
  locked_until         timestamptz,
  registration_ip      inet,
  last_login_at        timestamptz,
  is_sample            boolean NOT NULL DEFAULT false,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE verification_codes (
  id          bigserial PRIMARY KEY,
  user_id     uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  purpose     text NOT NULL CHECK (purpose IN ('email', 'phone', 'password_reset')),
  target      text NOT NULL,
  code_hash   text NOT NULL,
  expires_at  timestamptz NOT NULL,
  attempts    int NOT NULL DEFAULT 0,
  consumed_at timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX verification_codes_user_idx ON verification_codes (user_id, purpose, created_at DESC);

CREATE TABLE sessions (
  id_hash      text PRIMARY KEY,
  user_id      uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  csrf_token   text NOT NULL,
  ip           inet,
  user_agent   text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz NOT NULL,
  revoked_at   timestamptz
);
CREATE INDEX sessions_user_idx ON sessions (user_id);

CREATE TABLE files (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id      uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  kind          text NOT NULL CHECK (kind IN ('photo', 'verification')),
  storage_key   text NOT NULL,
  mime          text NOT NULL,
  size_bytes    int NOT NULL,
  original_name text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX files_owner_idx ON files (owner_id, kind);

CREATE TABLE employer_profiles (
  user_id             uuid PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  org_name            text,
  contact_person      text,
  logo_file_id        uuid REFERENCES files (id) ON DELETE SET NULL,
  description         text,
  phone               text,
  email               text,
  website             text,
  org_type            text NOT NULL DEFAULT 'family' CHECK (org_type IN ('family', 'agency', 'facility', 'business', 'other')),
  location_id         bigint REFERENCES locations (id),
  verification_status text NOT NULL DEFAULT 'unverified' CHECK (verification_status IN ('unverified', 'pending', 'verified', 'rejected')),
  updated_at          timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE subscriptions (
  id          bigserial PRIMARY KEY,
  employer_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  plan        text NOT NULL CHECK (plan IN ('free', 'paid')),
  starts_at   timestamptz NOT NULL DEFAULT now(),
  ends_at     timestamptz,
  granted_by  uuid,                                   -- admin.admin_users.id
  note        text,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX subscriptions_employer_idx ON subscriptions (employer_id, starts_at DESC);

CREATE TABLE jobs (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employer_id        uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  title              text NOT NULL,
  description        text NOT NULL DEFAULT '',
  care_category      text NOT NULL,
  skills             text[] NOT NULL DEFAULT '{}',
  experience_years   numeric(4,1) NOT NULL DEFAULT 0,
  certifications     text[] NOT NULL DEFAULT '{}',
  responsibilities   text,
  benefits           text,
  employment_type    text NOT NULL,
  pay_min            numeric(10,2),
  pay_max            numeric(10,2),
  pay_unit           text NOT NULL DEFAULT 'hour' CHECK (pay_unit IN ('hour', 'year')),
  schedule           jsonb NOT NULL DEFAULT '{}',
  schedule_note      text,
  start_date         date,
  show_start_date    boolean NOT NULL DEFAULT true,
  positions          int NOT NULL DEFAULT 1 CHECK (positions BETWEEN 1 AND 100),
  deadline           date,
  allow_reapply      boolean NOT NULL DEFAULT false,
  status             job_status NOT NULL DEFAULT 'draft',
  moderation_note    text,
  location_id        bigint REFERENCES locations (id),
  published_at       timestamptz,
  expiry_reminded_at timestamptz,
  is_sample          boolean NOT NULL DEFAULT false,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX jobs_status_idx ON jobs (status, published_at DESC);
CREATE INDEX jobs_employer_idx ON jobs (employer_id, created_at DESC);
CREATE INDEX jobs_skills_idx ON jobs USING gin (skills);

CREATE TABLE job_status_history (
  id          bigserial PRIMARY KEY,
  job_id      uuid NOT NULL REFERENCES jobs (id) ON DELETE CASCADE,
  from_status job_status,
  to_status   job_status NOT NULL,
  changed_by  uuid,                                   -- the employer, or an admin
  note        text,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX job_status_history_idx ON job_status_history (job_id, created_at);

CREATE TABLE applications (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id       uuid NOT NULL REFERENCES jobs (id) ON DELETE CASCADE,
  caregiver_id uuid NOT NULL,
  cover_note   text,
  status       application_status NOT NULL DEFAULT 'submitted',
  match_score  smallint,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX applications_one_active_idx ON applications (job_id, caregiver_id) WHERE status <> 'withdrawn';
CREATE INDEX applications_caregiver_idx ON applications (caregiver_id, created_at DESC);
CREATE INDEX applications_job_idx ON applications (job_id, status);

CREATE TABLE application_status_history (
  id             bigserial PRIMARY KEY,
  application_id uuid NOT NULL REFERENCES applications (id) ON DELETE CASCADE,
  from_status    application_status,
  to_status      application_status NOT NULL,
  changed_by     uuid,
  note           text,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX application_status_history_idx ON application_status_history (application_id, created_at);

CREATE TABLE invitations (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employer_id  uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  caregiver_id uuid NOT NULL,
  job_id       uuid NOT NULL REFERENCES jobs (id) ON DELETE CASCADE,
  message      text,
  status       invitation_status NOT NULL DEFAULT 'sent',
  created_at   timestamptz NOT NULL DEFAULT now(),
  viewed_at    timestamptz,
  responded_at timestamptz,
  expires_at   timestamptz NOT NULL
);
CREATE UNIQUE INDEX invitations_one_open_idx ON invitations (job_id, caregiver_id) WHERE status IN ('sent', 'viewed');
CREATE INDEX invitations_employer_window_idx ON invitations (employer_id, created_at DESC);
CREATE INDEX invitations_caregiver_idx ON invitations (caregiver_id, created_at DESC);

CREATE TABLE saved_caregivers (
  employer_id  uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  caregiver_id uuid NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (employer_id, caregiver_id)
);

CREATE TABLE interviews (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id   uuid NOT NULL REFERENCES applications (id) ON DELETE CASCADE,
  employer_id      uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  caregiver_id     uuid NOT NULL,
  scheduled_at     timestamptz NOT NULL,
  duration_minutes int NOT NULL DEFAULT 30 CHECK (duration_minutes BETWEEN 10 AND 480),
  mode             text NOT NULL CHECK (mode IN ('in_person', 'phone', 'video')),
  details          text,
  proposed_at      timestamptz,
  status           interview_status NOT NULL DEFAULT 'requested',
  reminder_sent_at timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX interviews_caregiver_idx ON interviews (caregiver_id, scheduled_at);
CREATE INDEX interviews_employer_idx ON interviews (employer_id, scheduled_at);

-- Conversations between a caregiver and an employer. user_id is in either user project; role says which.
CREATE TABLE conversations (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id          uuid REFERENCES jobs (id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  last_message_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE conversation_participants (
  conversation_id uuid NOT NULL REFERENCES conversations (id) ON DELETE CASCADE,
  user_id         uuid NOT NULL,
  role            member_role NOT NULL,
  last_read_at    timestamptz,
  PRIMARY KEY (conversation_id, user_id)
);
CREATE INDEX conversation_participants_user_idx ON conversation_participants (user_id);
CREATE TABLE messages (
  id              bigserial PRIMARY KEY,
  conversation_id uuid NOT NULL REFERENCES conversations (id) ON DELETE CASCADE,
  sender_id       uuid NOT NULL,
  body            text NOT NULL CHECK (length(body) BETWEEN 1 AND 5000),
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX messages_conversation_idx ON messages (conversation_id, created_at);
CREATE INDEX messages_sender_idx ON messages (sender_id, created_at DESC);

CREATE TABLE blocks (
  blocker_id uuid NOT NULL,
  blocked_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (blocker_id, blocked_id)
);

CREATE TABLE reviews (
  id             bigserial PRIMARY KEY,
  reviewer_id    uuid NOT NULL,
  reviewer_role  member_role NOT NULL,
  subject_id     uuid NOT NULL,
  application_id uuid NOT NULL REFERENCES applications (id) ON DELETE CASCADE,
  rating         smallint NOT NULL CHECK (rating BETWEEN 1 AND 5),
  body           text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (reviewer_id, application_id)
);
CREATE INDEX reviews_subject_idx ON reviews (subject_id, created_at DESC);

CREATE TABLE match_scores (
  job_id       uuid NOT NULL REFERENCES jobs (id) ON DELETE CASCADE,
  caregiver_id uuid NOT NULL,
  score        smallint NOT NULL,
  breakdown    jsonb NOT NULL,
  computed_at  timestamptz NOT NULL DEFAULT now(),
  notified_at  timestamptz,
  PRIMARY KEY (job_id, caregiver_id)
);
CREATE INDEX match_scores_caregiver_idx ON match_scores (caregiver_id, score DESC);

CREATE TABLE notifications (
  id         bigserial PRIMARY KEY,
  user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  type       text NOT NULL,
  title      text NOT NULL,
  body       text,
  link       text,
  read_at    timestamptz,
  emailed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX notifications_user_idx ON notifications (user_id, created_at DESC);

CREATE TABLE outbox (
  id              bigserial PRIMARY KEY,
  event_id        uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE,
  kind            text NOT NULL,
  payload         jsonb NOT NULL,
  attempts        int NOT NULL DEFAULT 0,
  last_error      text,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  delivered_at    timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX outbox_pending_idx ON outbox (next_attempt_at) WHERE delivered_at IS NULL;
