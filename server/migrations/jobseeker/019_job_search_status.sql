-- Asked when a job seeker signs up: are they actively looking for new opportunities,
-- and (only when yes) have they been out of work for the last 2 months. NULL = not asked (older accounts).
-- Private: shown to the member's own account and to Admin only, never to employers.
ALTER TABLE users ADD COLUMN IF NOT EXISTS actively_looking boolean;
ALTER TABLE users ADD COLUMN IF NOT EXISTS unemployed_2_months boolean;
