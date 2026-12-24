-- Unified marketplace: direct employer jobs and automatically collected (aggregated) jobs in one jobs table.
-- The Employer project owns all job listings: it already holds direct jobs, applications, invitations and
-- match scores, so aggregated jobs live here too and use the same search, map and recommendation code.
--   source_type = 'employer'   : posted on Care Job Board by an employer; application_type = 'internal'
--   source_type = 'aggregated' : collected from an authorized source;      application_type = 'external'
-- The collector (collector/, Python) writes aggregated jobs; admins manage it through the Admin app.

-- ---------- Job categories (configurable by admins) ----------
CREATE TABLE job_categories (
  slug            text PRIMARY KEY CHECK (slug ~ '^[a-z0-9][a-z0-9-]{1,39}$'),
  name            text NOT NULL CHECK (length(name) BETWEEN 2 AND 60),
  keywords        text[] NOT NULL DEFAULT '{}',   -- matched in titles (strong) and descriptions (weak)
  care_categories text[] NOT NULL DEFAULT '{}',   -- direct employer jobs of these care types belong here
  enabled         boolean NOT NULL DEFAULT true,
  sort            int NOT NULL DEFAULT 100,
  updated_at      timestamptz NOT NULL DEFAULT now()
);
INSERT INTO job_categories (slug, name, sort, care_categories, keywords) VALUES
  ('restaurant-food-service', 'Restaurant & Food Service', 10, '{dishwashing}',
   '{dishwasher,dish washer,dishwashing,coffee,cafe,café,line cook,prep cook,cook,chef,kitchen,server,waiter,waitress,busser,host,hostess,barista,bartender,food service,restaurant,crew member,food runner,cashier food,catering,baker}'),
  ('cleaning-housekeeping', 'Cleaning & Housekeeping', 20, '{housekeeping}',
   '{housekeeper,housekeeping,cleaner,cleaning,janitor,janitorial,custodian,custodial,maid,room attendant,environmental services,laundry}'),
  ('caregiving-healthcare', 'Caregiving & Healthcare Support', 30, '{child-care,senior-care,adult-care,pet-care,tutoring}',
   '{caregiver,care giver,home health aide,home care,personal care aide,nursing assistant,cna,companion,nanny,babysitter,childcare,child care,daycare,elder care,senior care,medical assistant,patient care,direct support professional,dsp,pet sitter,dog walker,tutor,caretaker,hha}'),
  ('warehouse-logistics', 'Warehouse & Logistics', 40, '{}',
   '{warehouse,picker,packer,forklift,material handler,shipping,receiving,inventory,fulfillment,loader,unloader,logistics,stocker,distribution center,order selector}'),
  ('construction-trades', 'Construction & Skilled Trades', 50, '{}',
   '{construction,carpenter,electrician,plumber,welder,hvac,laborer,roofer,painter,mason,apprentice,general labor,drywall,concrete,pipefitter}'),
  ('transportation', 'Transportation', 60, '{}',
   '{driver,cdl,truck driver,delivery driver,courier,chauffeur,bus driver,dispatcher,van driver,route driver}'),
  ('manufacturing', 'Manufacturing', 70, '{}',
   '{manufacturing,production,assembler,assembly,machine operator,machinist,fabricator,quality inspector,cnc,production worker,line worker}'),
  ('maintenance-repair', 'Maintenance & Repair', 80, '{}',
   '{maintenance,technician,mechanic,repair,facilities,handyman,groundskeeper,landscaper,maintenance tech,service technician}'),
  ('retail-customer-service', 'Retail & Customer Service', 90, '{}',
   '{retail,sales associate,store associate,cashier,customer service,call center,merchandiser,store manager,shift lead,team member,front desk,receptionist}'),
  ('office-administrative', 'Office & Administrative', 100, '{}',
   '{administrative,admin assistant,office,clerk,data entry,secretary,coordinator,bookkeeper,scheduler,office manager,executive assistant}');

-- ---------- Sources (authorized only) ----------
-- kind/identifier:  greenhouse/<board token>, lever/<site name>, ashby/<job board name>, rss/<feed URL>,
--                   authorized_api/<api name> (e.g. jooble; keys come from the collector's environment, never stored here)
CREATE TABLE job_sources (
  id                   bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name                 text NOT NULL CHECK (length(name) BETWEEN 2 AND 120),
  kind                 text NOT NULL CHECK (kind IN ('greenhouse', 'lever', 'ashby', 'rss', 'authorized_api')),
  identifier           text NOT NULL CHECK (length(identifier) BETWEEN 2 AND 500),
  config               jsonb NOT NULL DEFAULT '{}',
  terms_note           text,                             -- why collection is permitted (public API, licence, permission)
  enabled              boolean NOT NULL DEFAULT true,
  requires_review      boolean NOT NULL DEFAULT false,   -- hold every new listing from this source for an admin
  interval_hours       int NOT NULL DEFAULT 24 CHECK (interval_hours BETWEEN 1 AND 720),
  next_run_at          timestamptz NOT NULL DEFAULT now(),
  last_run_at          timestamptz,
  last_success_at      timestamptz,
  consecutive_failures int NOT NULL DEFAULT 0,
  last_error           text,
  created_by           uuid,                             -- admin id (Admin project)
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (kind, identifier)
);

CREATE TABLE collection_runs (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  source_id   bigint REFERENCES job_sources (id) ON DELETE CASCADE,  -- null: the verification pass
  kind        text NOT NULL DEFAULT 'collect' CHECK (kind IN ('collect', 'verify')),
  trigger     text NOT NULL DEFAULT 'schedule' CHECK (trigger IN ('schedule', 'manual')),
  status      text NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'success', 'partial', 'failed')),
  started_at  timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  fetched     int NOT NULL DEFAULT 0,
  created     int NOT NULL DEFAULT 0,
  updated     int NOT NULL DEFAULT 0,
  unchanged   int NOT NULL DEFAULT 0,
  duplicates  int NOT NULL DEFAULT 0,
  skipped     int NOT NULL DEFAULT 0,
  held        int NOT NULL DEFAULT 0,   -- saved for moderation
  closed      int NOT NULL DEFAULT 0,   -- marked unavailable or expired
  errors      int NOT NULL DEFAULT 0,
  message     text
);
CREATE INDEX collection_runs_source_idx ON collection_runs (source_id, started_at DESC);
CREATE INDEX collection_runs_started_idx ON collection_runs (started_at DESC);

CREATE TABLE collection_errors (
  id                  bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  run_id              bigint REFERENCES collection_runs (id) ON DELETE CASCADE,
  source_id           bigint REFERENCES job_sources (id) ON DELETE CASCADE,
  stage               text NOT NULL,          -- fetch, normalize, geocode, save, verify
  external_identifier text,
  message             text NOT NULL,
  created_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX collection_errors_idx ON collection_errors (created_at DESC);

CREATE TABLE collection_settings (
  key        text PRIMARY KEY,
  value      jsonb NOT NULL,
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO collection_settings (key, value) VALUES ('collection', '{
  "enabled": true,
  "moderation": "suspicious",
  "verify_batch": 150,
  "stale_days": 21,
  "max_age_days": 60,
  "run_requested_at": null
}');

-- Requests per day to metered APIs (e.g. Jooble: 100 a day), shared by every run.
CREATE TABLE collection_api_usage (
  api      text NOT NULL,
  day      date NOT NULL,
  requests int NOT NULL DEFAULT 0,
  PRIMARY KEY (api, day)
);

-- ---------- Jobs: one table for both kinds ----------
ALTER TABLE jobs ALTER COLUMN employer_id DROP NOT NULL;
ALTER TABLE jobs
  ADD COLUMN source_type         text NOT NULL DEFAULT 'employer' CHECK (source_type IN ('employer', 'aggregated')),
  ADD COLUMN application_type    text NOT NULL DEFAULT 'internal' CHECK (application_type IN ('internal', 'external')),
  ADD COLUMN source_id           bigint REFERENCES job_sources (id) ON DELETE CASCADE,
  ADD COLUMN external_identifier text,
  ADD COLUMN company_name        text,
  ADD COLUMN category            text REFERENCES job_categories (slug) ON UPDATE CASCADE ON DELETE SET NULL,
  ADD COLUMN preferred_skills    text[] NOT NULL DEFAULT '{}',
  ADD COLUMN experience_level    text CHECK (experience_level IN ('entry', 'mid', 'senior')),
  ADD COLUMN country             char(2) NOT NULL DEFAULT 'US',
  ADD COLUMN application_url     text CHECK (application_url ~ '^https?://'),
  ADD COLUMN original_job_url    text CHECK (original_job_url ~ '^https?://'),
  ADD COLUMN posted_at           timestamptz,           -- the original publication date
  ADD COLUMN expires_at          timestamptz,
  ADD COLUMN last_seen_at        timestamptz,           -- the last time the source still listed the job
  ADD COLUMN last_verified_at    timestamptz,
  ADD COLUMN verification_status text NOT NULL DEFAULT 'active' CHECK (verification_status IN ('active', 'unverified', 'unavailable', 'expired')),
  ADD COLUMN verification_note   text,
  ADD COLUMN content_hash        text,
  ADD COLUMN suspicious_reasons  text[] NOT NULL DEFAULT '{}';
ALTER TABLE jobs ADD CONSTRAINT jobs_source_shape CHECK (
  (source_type = 'employer' AND employer_id IS NOT NULL AND application_type = 'internal' AND source_id IS NULL)
  OR (source_type = 'aggregated' AND employer_id IS NULL AND application_type = 'external' AND source_id IS NOT NULL
      AND external_identifier IS NOT NULL AND company_name IS NOT NULL AND application_url IS NOT NULL));
CREATE UNIQUE INDEX jobs_source_external_uq ON jobs (source_id, external_identifier) WHERE source_id IS NOT NULL;
CREATE INDEX jobs_original_url_idx ON jobs (original_job_url) WHERE original_job_url IS NOT NULL;
CREATE INDEX jobs_category_idx ON jobs (category, status);
CREATE INDEX jobs_source_type_idx ON jobs (source_type, status, published_at DESC);
CREATE INDEX jobs_dedupe_idx ON jobs (lower(company_name), lower(title)) WHERE source_type = 'aggregated';
CREATE INDEX jobs_verify_idx ON jobs (last_verified_at NULLS FIRST) WHERE source_type = 'aggregated' AND status = 'published';

-- Direct employer jobs get their category from their care type (kept in step by a trigger).
CREATE FUNCTION jobs_employer_category() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.source_type = 'employer' THEN
    NEW.category := (SELECT slug FROM job_categories WHERE NEW.care_category = ANY (care_categories) ORDER BY sort LIMIT 1);
    NEW.posted_at := coalesce(NEW.published_at, NEW.posted_at);
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER jobs_employer_category BEFORE INSERT OR UPDATE OF care_category, published_at ON jobs
  FOR EACH ROW EXECUTE FUNCTION jobs_employer_category();
UPDATE jobs SET care_category = care_category;   -- fill category and posted_at for existing jobs

-- Applications through Care Job Board are for direct employer jobs only; external jobs are applied to on the
-- employer's own site. Enforced here as well as in the API.
CREATE FUNCTION applications_internal_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (SELECT application_type FROM jobs WHERE id = NEW.job_id) <> 'internal' THEN
    RAISE EXCEPTION 'external jobs do not take applications here' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER applications_internal_only BEFORE INSERT ON applications FOR EACH ROW EXECUTE FUNCTION applications_internal_only();
CREATE TRIGGER invitations_internal_only BEFORE INSERT ON invitations FOR EACH ROW EXECUTE FUNCTION applications_internal_only();

-- What the duplicate check decided for listings that were not saved as new jobs.
CREATE TABLE job_duplicates (
  id                  bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  source_id           bigint NOT NULL REFERENCES job_sources (id) ON DELETE CASCADE,
  external_identifier text NOT NULL,
  title               text,
  original_job_url    text,
  duplicate_of        uuid NOT NULL REFERENCES jobs (id) ON DELETE CASCADE,
  rule                text NOT NULL,     -- same_url, same_company_title_location, similar_description
  similarity          real,
  detected_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (source_id, external_identifier)
);
