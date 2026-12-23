-- ADMIN project: staff accounts, the account registry, monitoring, fraud and security.
CREATE SCHEMA IF NOT EXISTS extensions;
CREATE EXTENSION IF NOT EXISTS citext WITH SCHEMA extensions;

CREATE TYPE admin_role AS ENUM ('admin', 'super_admin');
CREATE TYPE member_role AS ENUM ('caregiver', 'employer');
CREATE TYPE account_status AS ENUM ('active', 'suspended', 'banned');

-- ---------- Staff ----------
CREATE TABLE admin_users (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  role           admin_role NOT NULL DEFAULT 'admin',
  first_name     text NOT NULL,
  last_name      text NOT NULL,
  email          citext NOT NULL UNIQUE,
  password_hash  text NOT NULL,
  status         text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  status_reason  text,
  mfa_secret     text,                   -- AES-256-GCM encrypted TOTP secret
  mfa_enabled_at timestamptz,
  failed_logins  int NOT NULL DEFAULT 0,
  locked_until   timestamptz,
  last_login_at  timestamptz,
  created_by     uuid REFERENCES admin_users (id) ON DELETE SET NULL,
  created_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE admin_permissions (
  admin_id   uuid NOT NULL REFERENCES admin_users (id) ON DELETE CASCADE,
  permission text NOT NULL,
  granted_by uuid REFERENCES admin_users (id) ON DELETE SET NULL,
  granted_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (admin_id, permission)
);

CREATE TABLE admin_sessions (
  id_hash      text PRIMARY KEY,
  admin_id     uuid NOT NULL REFERENCES admin_users (id) ON DELETE CASCADE,
  csrf_token   text NOT NULL,
  mfa_passed   boolean NOT NULL DEFAULT false,
  ip           inet,
  user_agent   text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz NOT NULL,
  revoked_at   timestamptz
);
CREATE INDEX admin_sessions_admin_idx ON admin_sessions (admin_id);

-- Approved VPN networks for the admin application.
CREATE TABLE vpn_networks (
  id         bigserial PRIMARY KEY,
  cidr       cidr NOT NULL UNIQUE,
  label      text NOT NULL,
  created_by uuid REFERENCES admin_users (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Security configuration (fraud rules etc.), editable by Super Admin.
CREATE TABLE security_config (
  key        text PRIMARY KEY,
  value      jsonb NOT NULL,
  updated_by uuid REFERENCES admin_users (id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO security_config (key, value) VALUES
  ('fraud_rules', '{
    "weights": {"vpn":10,"proxy":20,"tor":30,"datacenter":10,"shared_ip":20,"failed_logins":15,"reports":25,"message_burst":15,"invitation_burst":15,"unverified_old":5},
    "thresholds": {"alert":40,"high":70},
    "shared_ip_min_accounts": 4,
    "failed_logins_min": 5,
    "reports_min": 2,
    "message_burst_min": 60,
    "invitation_burst_min": 20
  }');

-- ---------- Account registry ----------
-- One row per caregiver or employer account, with the same id as the user's row in their own project.
-- Emails and phones are stored only as SHA-256 hashes: enough to stop duplicates across both projects,
-- without copying contact details here.
--   state:  pending  = reserved during registration
--           active   = account exists
--           released = registration failed or was abandoned (the email/phone can be used again)
--   status: mirrors the enforced status in the user's own project.
CREATE TABLE accounts (
  id                    uuid PRIMARY KEY,
  role                  member_role NOT NULL,
  email_hash            text NOT NULL,
  phone_hash            text,
  state                 text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'active', 'released')),
  status                account_status NOT NULL DEFAULT 'active',
  status_reason         text,
  verification_required boolean NOT NULL DEFAULT false,
  registration_ip       inet,
  last_login_at         timestamptz,
  last_login_ip         inet,
  risk_score            smallint NOT NULL DEFAULT 0,
  risk_updated_at       timestamptz,
  is_sample             boolean NOT NULL DEFAULT false,
  created_at            timestamptz NOT NULL DEFAULT now(),
  activated_at          timestamptz,
  updated_at            timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX accounts_email_unique ON accounts (email_hash) WHERE state <> 'released';
CREATE UNIQUE INDEX accounts_phone_unique ON accounts (phone_hash) WHERE state <> 'released' AND phone_hash IS NOT NULL;
CREATE INDEX accounts_role_status_idx ON accounts (role, status, created_at DESC);
CREATE INDEX accounts_risk_idx ON accounts (risk_score DESC);
CREATE INDEX accounts_pending_idx ON accounts (created_at) WHERE state = 'pending';

-- IP intelligence cache (VPN / proxy / Tor / datacenter flags and approximate location).
CREATE TABLE ip_intel (
  ip            inet PRIMARY KEY,
  provider      text NOT NULL,
  is_vpn        boolean,
  is_proxy      boolean,
  is_tor        boolean,
  is_datacenter boolean,
  country       text,
  region        text,
  city          text,
  raw           jsonb NOT NULL DEFAULT '{}',
  fetched_at    timestamptz NOT NULL DEFAULT now()
);

-- Registration and sign-in IPs.
CREATE TABLE ip_history (
  id              bigserial PRIMARY KEY,
  source_event_id uuid UNIQUE,            -- outbox event id, so retried deliveries are not duplicated
  account_id      uuid REFERENCES accounts (id) ON DELETE CASCADE,
  admin_id        uuid REFERENCES admin_users (id) ON DELETE CASCADE,
  event           text NOT NULL CHECK (event IN ('register', 'login', 'admin_login')),
  ip              inet,
  user_agent      text,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ip_history_account_idx ON ip_history (account_id, created_at DESC);
CREATE INDEX ip_history_ip_idx ON ip_history (ip, created_at DESC);

CREATE TABLE risk_scores (
  id          bigserial PRIMARY KEY,
  account_id  uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  score       smallint NOT NULL,
  signals     jsonb NOT NULL,
  computed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX risk_scores_account_idx ON risk_scores (account_id, computed_at DESC);

CREATE TABLE fraud_alerts (
  id          bigserial PRIMARY KEY,
  account_id  uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  kind        text NOT NULL,
  severity    text NOT NULL CHECK (severity IN ('low', 'medium', 'high')),
  details     jsonb NOT NULL DEFAULT '{}',
  status      text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'acknowledged', 'resolved', 'dismissed')),
  resolved_by uuid REFERENCES admin_users (id) ON DELETE SET NULL,
  resolved_at timestamptz,
  note        text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX fraud_alerts_one_open_idx ON fraud_alerts (account_id, kind) WHERE status IN ('open', 'acknowledged');
CREATE INDEX fraud_alerts_status_idx ON fraud_alerts (status, created_at DESC);

CREATE TABLE admin_notes (
  id         bigserial PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  admin_id   uuid REFERENCES admin_users (id) ON DELETE SET NULL,
  body       text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX admin_notes_account_idx ON admin_notes (account_id, created_at DESC);

-- Administrative actions on member accounts. Written before the action is applied in the user's project.
CREATE TABLE account_actions (
  id           bigserial PRIMARY KEY,
  account_id   uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  admin_id     uuid REFERENCES admin_users (id) ON DELETE SET NULL,
  action       text NOT NULL CHECK (action IN ('suspend', 'ban', 'restore', 'revoke_sessions', 'require_verification')),
  reason       text NOT NULL,
  result       text NOT NULL DEFAULT 'pending' CHECK (result IN ('pending', 'done', 'failed')),
  error        text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz
);
CREATE INDEX account_actions_account_idx ON account_actions (account_id, created_at DESC);
CREATE INDEX account_actions_pending_idx ON account_actions (created_at) WHERE result = 'pending';

-- Member reports (moderation queue).
CREATE TABLE reports (
  id                  bigserial PRIMARY KEY,
  reporter_id         uuid,
  reporter_role       member_role,
  target_type         text NOT NULL CHECK (target_type IN ('user', 'job', 'message')),
  target_id           text NOT NULL,
  reported_account_id uuid REFERENCES accounts (id) ON DELETE SET NULL,
  reason              text NOT NULL,
  details             text,
  message_excerpt     text,              -- copy of a reported message, so it can be judged in context
  status              text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'reviewing', 'resolved', 'dismissed')),
  reviewed_by         uuid REFERENCES admin_users (id) ON DELETE SET NULL,
  resolution_note     text,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX reports_status_idx ON reports (status, created_at DESC);
CREATE INDEX reports_account_idx ON reports (reported_account_id);

-- ---------- Logs (append-only for the backend role; see rls_extra.sql) ----------
CREATE TABLE audit_logs (
  id              bigserial PRIMARY KEY,
  source_event_id uuid UNIQUE,
  actor_type      text NOT NULL CHECK (actor_type IN ('admin', 'caregiver', 'employer', 'system')),
  actor_id        uuid,
  action          text NOT NULL,
  target_type     text,
  target_id       text,
  ip              inet,
  meta            jsonb NOT NULL DEFAULT '{}',
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_logs_created_idx ON audit_logs (created_at DESC);
CREATE INDEX audit_logs_actor_idx ON audit_logs (actor_id, created_at DESC);

CREATE TABLE security_events (
  id              bigserial PRIMARY KEY,
  source_event_id uuid UNIQUE,
  account_id      uuid,                  -- member account (admin.accounts.id), if any
  admin_id        uuid,                  -- staff account, if any
  kind            text NOT NULL,
  ip              inet,
  meta            jsonb NOT NULL DEFAULT '{}',
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX security_events_created_idx ON security_events (created_at DESC);
CREATE INDEX security_events_kind_idx ON security_events (kind, created_at DESC);
CREATE INDEX security_events_account_idx ON security_events (account_id, created_at DESC);
