-- WEBSITE project: public, non-sensitive configuration and reference data.

CREATE TABLE settings (
  key        text PRIMARY KEY,
  value      jsonb NOT NULL,
  updated_by uuid,                       -- admin.admin_users.id
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO settings (key, value) VALUES
  -- Recommendation configuration (weights are relative; Super Admin can change them).
  ('match_weights_jobs',       '{"distance":35,"skills":25,"experience":15,"availability":15,"certifications":10,"pay":0}'),
  ('match_weights_caregivers', '{"distance":30,"skills":25,"experience":15,"availability":15,"certifications":10,"pay":5}'),
  -- Map provider and search radius configuration.
  ('map',                      '{"provider":"openstreetmap","default_radius":25,"max_radius":100,"radius_options":[5,10,25,50]}'),
  -- Subscription plans: invitation allowance per plan and window.
  ('invitation_limits',        '{"free":2,"paid":50,"window_days":15,"expires_after_days":14}'),
  ('jobs',                     '{"require_approval":false,"default_days_open":60,"new_match_notify_threshold":70}'),
  ('pricing',                  '{"paid_monthly_usd":null,"currency":"USD"}');

-- Care categories (types of care). Slugs are used by the API; names are shown on the site.
CREATE TABLE care_categories (
  slug       text PRIMARY KEY,
  name       text NOT NULL,
  sort_order int NOT NULL DEFAULT 0,
  active     boolean NOT NULL DEFAULT true
);
INSERT INTO care_categories (slug, name, sort_order) VALUES
  ('child-care', 'Child care', 1), ('senior-care', 'Senior care', 2), ('adult-care', 'Adult care', 3),
  ('pet-care', 'Pet care', 4), ('housekeeping', 'Housekeeping', 5), ('tutoring', 'Tutoring', 6);

-- Job categories (employment types).
CREATE TABLE job_categories (
  slug       text PRIMARY KEY,
  name       text NOT NULL,
  sort_order int NOT NULL DEFAULT 0,
  active     boolean NOT NULL DEFAULT true
);
INSERT INTO job_categories (slug, name, sort_order) VALUES
  ('full_time', 'Full-time', 1), ('part_time', 'Part-time', 2), ('occasional', 'Occasional', 3),
  ('live_in', 'Live-in', 4), ('temporary', 'Temporary', 5);

-- US ZIP code centres (loaded by `npm run zips`, GeoNames CC BY 4.0). Plain numbers: distance work happens
-- in the Job Seeker and Employer projects, which have PostGIS.
CREATE TABLE zip_codes (
  zip   char(5) PRIMARY KEY,
  city  text NOT NULL,
  state char(2) NOT NULL,
  lat   double precision NOT NULL,
  lng   double precision NOT NULL
);

-- Public announcements shown on the site.
CREATE TABLE announcements (
  id         bigserial PRIMARY KEY,
  title      text NOT NULL,
  body       text,
  link       text,
  audience   text NOT NULL DEFAULT 'all' CHECK (audience IN ('all', 'caregiver', 'employer')),
  starts_at  timestamptz NOT NULL DEFAULT now(),
  ends_at    timestamptz,
  published  boolean NOT NULL DEFAULT false,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX announcements_live_idx ON announcements (published, starts_at DESC);

-- Editable public text blocks (key -> content).
CREATE TABLE site_content (
  key        text PRIMARY KEY,
  value      jsonb NOT NULL,
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);
