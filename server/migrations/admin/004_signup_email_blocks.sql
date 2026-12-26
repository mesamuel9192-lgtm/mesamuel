-- Sign-up requests per email (hashed), and emails blocked for a while after too many requests or failed codes.
-- Only the hash and a masked hint (for example "ma***@gmail.com") are kept; admins can lift a block early.
CREATE TABLE IF NOT EXISTS signup_attempts (
  id          bigserial PRIMARY KEY,
  email_hash  text NOT NULL,
  kind        text NOT NULL CHECK (kind IN ('request', 'resend', 'failed')),
  ip          text,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS signup_attempts_email_idx ON signup_attempts (email_hash, created_at);

CREATE TABLE IF NOT EXISTS blocked_signup_emails (
  email_hash    text PRIMARY KEY,
  email_hint    text NOT NULL,
  reason        text NOT NULL,
  blocked_until timestamptz NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  released_at   timestamptz,
  released_by   uuid
);
