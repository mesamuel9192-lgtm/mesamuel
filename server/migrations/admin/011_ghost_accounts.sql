-- Ghost accounts (fraud finding) and the "safe" mark.
-- accounts.is_ghost: the account is a ghost run by Super Admins (its profile is in the Employer project).
-- accounts.trust_status 'safe': a member who showed good judgement, e.g. reported a ghost's job instead of applying.
ALTER TABLE accounts
  ADD COLUMN IF NOT EXISTS is_ghost     boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS trust_status text CHECK (trust_status IN ('safe')),
  ADD COLUMN IF NOT EXISTS trust_reason text CHECK (length(trust_reason) <= 300),
  ADD COLUMN IF NOT EXISTS trust_at     timestamptz;

-- What members did with a ghost: invited, applied, messaged, reported, hidden. Indicators for a person to review;
-- applying to a ghost's job alone does not prove fraud.
CREATE TABLE IF NOT EXISTS ghost_events (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  created_at  timestamptz NOT NULL DEFAULT now(),
  ghost_id    uuid NOT NULL,
  account_id  uuid,
  kind        text NOT NULL CHECK (kind IN ('invited', 'applied', 'messaged', 'reported', 'hidden', 'unhidden')),
  job_id      uuid,
  admin_id    uuid REFERENCES admin_users (id) ON DELETE SET NULL,
  detail      jsonb NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS ghost_events_ghost_idx ON ghost_events (ghost_id, created_at DESC);
CREATE INDEX IF NOT EXISTS ghost_events_account_idx ON ghost_events (account_id, created_at DESC);
