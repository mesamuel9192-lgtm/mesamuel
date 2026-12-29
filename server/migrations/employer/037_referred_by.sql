-- Sign-up: who told the person about SkiledJob, when they chose "Friend, family or coworker". Either the friend's
-- referral code, or the friend's name and where they live (city and state, or ZIP code), as the person typed it.
ALTER TABLE users ADD COLUMN IF NOT EXISTS referred_by_code text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS referred_by_name text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS referred_by_location text;
