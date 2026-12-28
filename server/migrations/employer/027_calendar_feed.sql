-- A private calendar link (iCal feed) of the member's interviews, for Google Calendar, Outlook or Apple Calendar to
-- subscribe to. Only a SHA-256 hash of the link's secret is stored; the member can make a new link or turn it off.
ALTER TABLE users ADD COLUMN IF NOT EXISTS calendar_feed_hash text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS calendar_feed_created_at timestamptz;
CREATE UNIQUE INDEX IF NOT EXISTS users_calendar_feed_hash_idx ON users (calendar_feed_hash) WHERE calendar_feed_hash IS NOT NULL;
