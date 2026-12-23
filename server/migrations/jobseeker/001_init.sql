-- JOB SEEKER project: caregivers and everything about them.
CREATE SCHEMA IF NOT EXISTS extensions;
CREATE EXTENSION IF NOT EXISTS postgis WITH SCHEMA extensions;
CREATE EXTENSION IF NOT EXISTS citext WITH SCHEMA extensions;

CREATE TYPE user_status AS ENUM ('active', 'suspended', 'banned');
CREATE TYPE contact_method AS ENUM ('email', 'phone', 'both');

-- A caregiver's place. geog is the most precise point held (ZIP centre, or a device point the caregiver chose to share).
-- public_* is always the ZIP centre: the only point used for maps and for distances shown to others.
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
CREATE INDEX locations_geog_idx ON locations USING gist (geog);

-- id is created by the backend and is the same id used in every other project (admin.accounts.id).
CREATE TABLE users (
  id                   uuid PRIMARY KEY,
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
  kind          text NOT NULL CHECK (kind IN ('photo', 'resume', 'document')),
  storage_key   text NOT NULL,
  mime          text NOT NULL,
  size_bytes    int NOT NULL,
  original_name text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX files_owner_idx ON files (owner_id, kind);

CREATE TABLE caregiver_profiles (
  user_id            uuid PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  photo_file_id      uuid REFERENCES files (id) ON DELETE SET NULL,
  headline           text,
  intro              text,
  experience_years   numeric(4,1) NOT NULL DEFAULT 0,
  experience_text    text,
  care_categories    text[] NOT NULL DEFAULT '{}',
  skills             text[] NOT NULL DEFAULT '{}',
  certifications     text[] NOT NULL DEFAULT '{}',
  education          text,
  languages          text[] NOT NULL DEFAULT '{}',
  availability       jsonb NOT NULL DEFAULT '{}',   -- {"mon":["morning","evening"], ...}
  available_from     date,                           -- earliest start date
  hours_per_week     int,
  share_availability boolean NOT NULL DEFAULT true,  -- show availability and start date to employers
  employment_types   text[] NOT NULL DEFAULT '{}',   -- preferred job types
  rate_min           numeric(8,2),                   -- salary expectations (hourly)
  rate_max           numeric(8,2),
  has_transportation boolean NOT NULL DEFAULT false,
  max_travel_miles   int NOT NULL DEFAULT 25,
  location_id        bigint REFERENCES locations (id),
  is_visible         boolean NOT NULL DEFAULT true,
  updated_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX caregiver_profiles_skills_idx ON caregiver_profiles USING gin (skills);
CREATE INDEX caregiver_profiles_categories_idx ON caregiver_profiles USING gin (care_categories);

CREATE TABLE caregiver_employment (
  id            bigserial PRIMARY KEY,
  caregiver_id  uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  employer_name text NOT NULL,
  role          text NOT NULL,
  start_date    date,
  end_date      date,
  description   text
);
CREATE INDEX caregiver_employment_idx ON caregiver_employment (caregiver_id);

CREATE TABLE caregiver_references (
  id           bigserial PRIMARY KEY,
  caregiver_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  name         text NOT NULL,
  relationship text,
  phone        text,
  email        text
);
CREATE INDEX caregiver_references_idx ON caregiver_references (caregiver_id);

-- job_id points to employer.jobs.id (another project: checked by the backend, not by a foreign key).
CREATE TABLE saved_jobs (
  caregiver_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  job_id       uuid NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (caregiver_id, job_id)
);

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

-- Events for the Admin project, written in the same transaction as the change they describe,
-- and delivered (with retries) by the backend's reconciler. event_id makes delivery idempotent.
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
