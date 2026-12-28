-- When each person accepted the Terms of use and Privacy policy on the sign-up form, and which version.
-- Accounts made before the checkbox existed stay empty: they were never asked, so no acceptance is recorded for them.
ALTER TABLE users ADD COLUMN IF NOT EXISTS terms_accepted_at timestamptz;
ALTER TABLE users ADD COLUMN IF NOT EXISTS terms_version text;
