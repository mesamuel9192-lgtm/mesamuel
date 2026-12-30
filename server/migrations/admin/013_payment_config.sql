-- Card payments (Stripe), set by the Super Admin in Admin -> Subscriptions. One row.
-- The Stripe secret key and webhook signing secret are stored encrypted (AES-256-GCM, lib/crypto.js) and never
-- sent back to any browser: Admin sees only whether they are set and the last 4 characters.
-- Card numbers never reach SkiledJob: people pay on Stripe's own checkout page.
CREATE TABLE IF NOT EXISTS payment_config (
  id smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  enabled boolean NOT NULL DEFAULT false,
  secret_key_enc text,
  secret_key_last4 text,
  webhook_secret_enc text,
  unlock_price_cents integer CHECK (unlock_price_cents IS NULL OR unlock_price_cents BETWEEN 50 AND 100000),
  unlock_days integer NOT NULL DEFAULT 30 CHECK (unlock_days BETWEEN 1 AND 365),
  currency text NOT NULL DEFAULT 'usd' CHECK (currency = 'usd'),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid
);
INSERT INTO payment_config (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
