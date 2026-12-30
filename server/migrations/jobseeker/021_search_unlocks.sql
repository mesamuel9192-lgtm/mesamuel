-- Paid search unlocks: a job seeker pays once by card (Stripe Checkout) for unlimited job searches for a number of
-- days. No automatic renewal. A row is 'paid' only after SkiledJob checked the payment with Stripe (the checkout
-- session fetched from Stripe's API, or a webhook with a valid Stripe signature). No card details are stored.
CREATE TABLE IF NOT EXISTS search_unlocks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  stripe_session_id text NOT NULL UNIQUE,
  stripe_payment_intent text,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid', 'refunded')),
  amount_cents integer NOT NULL,
  currency text NOT NULL,
  days integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  paid_at timestamptz,
  unlocked_until timestamptz
);
CREATE INDEX IF NOT EXISTS search_unlocks_user ON search_unlocks (user_id, status, unlocked_until);
CREATE INDEX IF NOT EXISTS search_unlocks_intent ON search_unlocks (stripe_payment_intent);
