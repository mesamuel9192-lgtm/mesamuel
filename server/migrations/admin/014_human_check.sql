-- Human check (Cloudflare Turnstile) on sign-up, log in (members and Admin) and forgot password. One row.
-- Off until a Super Admin enters the keys and switches it on (Admin -> Platform settings). The site key is public
-- (shown in pages); the secret key is stored encrypted (lib/crypto.js) and never sent back to a browser.
CREATE TABLE IF NOT EXISTS human_check_config (
  id smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  enabled boolean NOT NULL DEFAULT false,
  site_key text,
  secret_key_enc text,
  secret_key_last4 text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid
);
INSERT INTO human_check_config (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
