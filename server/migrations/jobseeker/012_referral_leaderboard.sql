-- Referral leaderboard (Job Seeker project): only members who choose to appear are listed, by first name and last
-- initial and their number of qualified referrals. Off by default.
ALTER TABLE referral_codes ADD COLUMN IF NOT EXISTS show_on_leaderboard boolean NOT NULL DEFAULT false;
