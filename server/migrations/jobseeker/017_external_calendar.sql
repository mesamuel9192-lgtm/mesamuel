-- The member's own Google, Outlook or iCloud calendar, shown read-only in the SkiledJob calendar. The private iCal
-- address is a secret: stored encrypted (AES-256-GCM, server key), never shown back in full. Its events are not stored.
ALTER TABLE users ADD COLUMN IF NOT EXISTS external_calendar_enc text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS external_calendar_name text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS external_calendar_added_at timestamptz;
