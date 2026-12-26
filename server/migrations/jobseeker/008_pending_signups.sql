-- Sign-ups waiting for their email and phone codes. No account exists until the codes are confirmed
-- (routes/auth.js); then the account is created and this row is deleted. Rows expire after 30 minutes.
CREATE TABLE IF NOT EXISTS pending_signups (
  id              uuid PRIMARY KEY,
  token_hash      text NOT NULL UNIQUE,
  email           text NOT NULL,
  phone           text NOT NULL,
  password_hash   text NOT NULL,
  data            jsonb NOT NULL,
  ip              text,
  email_code_hash text,
  phone_code_hash text,
  email_ok        boolean NOT NULL DEFAULT false,
  phone_ok        boolean NOT NULL DEFAULT false,
  wrong_codes     int NOT NULL DEFAULT 0,
  resends         int NOT NULL DEFAULT 0,
  last_sent_at    timestamptz NOT NULL DEFAULT now(),
  expires_at      timestamptz NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS pending_signups_email_idx ON pending_signups (lower(email));
CREATE INDEX IF NOT EXISTS pending_signups_expires_idx ON pending_signups (expires_at);
