-- Ghost accounts: the contact details shown for an employer ghost are a Super Admin's own monitored email and phone,
-- and only when ghost_show_contact is on. ghost_twin_id: the job seeker ghost of the same person (Job Seeker project).
ALTER TABLE users ADD COLUMN IF NOT EXISTS ghost_contact_email text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS ghost_contact_phone text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS ghost_show_contact boolean NOT NULL DEFAULT false;
ALTER TABLE users ADD COLUMN IF NOT EXISTS ghost_twin_id uuid;
