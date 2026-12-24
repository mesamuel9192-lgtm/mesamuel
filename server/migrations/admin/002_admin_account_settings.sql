-- Admin → Account settings: moving to a new authenticator app. The new secret waits here (encrypted, like mfa_secret)
-- until the admin proves it works with a code; only then does it replace the old one.
ALTER TABLE admin_users
  ADD COLUMN mfa_pending_secret     text,
  ADD COLUMN mfa_pending_at         timestamptz,
  ADD COLUMN password_changed_at    timestamptz;
