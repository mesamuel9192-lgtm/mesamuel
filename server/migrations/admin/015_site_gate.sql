-- "Check every visitor": when switched on (and the Turnstile keys are set), every visitor passes the Cloudflare human
-- check once before any page of the job board opens. Off by default. The API, photos, styles and scripts are not covered.
ALTER TABLE human_check_config ADD COLUMN IF NOT EXISTS gate_site boolean NOT NULL DEFAULT false;
