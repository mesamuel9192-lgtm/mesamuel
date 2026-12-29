-- Ghost accounts: a default message for invitations (Admin -> Ghost accounts). The invite form starts with it, and a
-- Super Admin can change it there or save the message they just wrote as the new default.
ALTER TABLE users ADD COLUMN IF NOT EXISTS ghost_invite_message text;
