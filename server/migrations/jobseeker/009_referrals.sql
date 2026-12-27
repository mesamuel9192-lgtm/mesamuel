-- Invite friends (Job Seeker project). Every job seeker has one referral code. A friend who creates a job seeker
-- account with it (after confirming their email code) is linked to them once, ever. Progress (profile completed,
-- applications) is recorded by the backend when it really happens. A reward is only created when the program is
-- on (Admin → Referrals), the referral meets the qualification rule, and it is always approved by a person.
-- Admin decisions are audited in the Admin project; reward history is kept here, next to the rewards.

CREATE TABLE IF NOT EXISTS referral_codes (
  user_id    uuid PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  code       text NOT NULL UNIQUE CHECK (code ~ '^[A-Z0-9]{8}$'),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Email invitations sent through the site. The friend's address is kept only as a hash (to recognise their sign-up)
-- and a masked hint for the member's list ("m•••@gmail.com").
CREATE TABLE IF NOT EXISTS referral_invites (
  id          bigserial PRIMARY KEY,
  referrer_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  email_hash  text NOT NULL,
  email_hint  text NOT NULL,
  status      text NOT NULL DEFAULT 'sent' CHECK (status IN ('sent', 'registered')),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS referral_invites_referrer_idx ON referral_invites (referrer_id, created_at DESC);
CREATE INDEX IF NOT EXISTS referral_invites_email_idx ON referral_invites (email_hash);

CREATE TABLE IF NOT EXISTS referrals (
  id                   bigserial PRIMARY KEY,
  referrer_id          uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  referred_id          uuid NOT NULL UNIQUE REFERENCES users (id) ON DELETE CASCADE,  -- one credit per person
  code                 text NOT NULL,
  invite_id            bigint REFERENCES referral_invites (id) ON DELETE SET NULL,
  registered_at        timestamptz NOT NULL DEFAULT now(),
  profile_completed_at timestamptz,
  first_applied_at     timestamptz,
  applications         int NOT NULL DEFAULT 0,
  last_activity        text NOT NULL DEFAULT 'registered',
  last_activity_at     timestamptz NOT NULL DEFAULT now(),
  qualified_at         timestamptz,
  flags                text[] NOT NULL DEFAULT '{}',
  review_status        text NOT NULL DEFAULT 'ok' CHECK (review_status IN ('ok', 'flagged', 'cleared', 'rejected')),
  review_note          text,
  reviewed_by          uuid,             -- Admin project admin_users.id (another database: no foreign key)
  reviewed_at          timestamptz,
  CHECK (referrer_id <> referred_id)
);
CREATE INDEX IF NOT EXISTS referrals_referrer_idx ON referrals (referrer_id, registered_at DESC);
CREATE INDEX IF NOT EXISTS referrals_review_idx ON referrals (review_status) WHERE review_status = 'flagged';

CREATE TABLE IF NOT EXISTS referral_rewards (
  id            bigserial PRIMARY KEY,
  referral_id   bigint NOT NULL UNIQUE REFERENCES referrals (id) ON DELETE CASCADE,  -- one reward per referral
  user_id       uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  reward_type   text NOT NULL CHECK (reward_type IN ('points')),
  amount        int NOT NULL CHECK (amount > 0),
  status        text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'expired')),
  campaign      text,
  expires_at    timestamptz,
  decided_by    uuid,
  decided_at    timestamptz,
  decision_note text,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS referral_rewards_user_idx ON referral_rewards (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS referral_rewards_status_idx ON referral_rewards (status, created_at);

-- Every change to a reward, in order (created, approved, rejected, expired).
CREATE TABLE IF NOT EXISTS referral_reward_events (
  id         bigserial PRIMARY KEY,
  reward_id  bigint NOT NULL REFERENCES referral_rewards (id) ON DELETE CASCADE,
  action     text NOT NULL CHECK (action IN ('created', 'approved', 'rejected', 'expired')),
  actor_type text NOT NULL CHECK (actor_type IN ('system', 'admin')),
  actor_id   uuid,
  note       text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS referral_reward_events_reward_idx ON referral_reward_events (reward_id, created_at);
