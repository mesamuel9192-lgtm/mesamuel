-- What an employer shares with job seekers, and with whom (see services/employerInfo.js).
-- Everything is off until the employer turns it on. A private home's street address is only ever
-- shown to a job seeker with a scheduled interview or who was hired, and only if the family allows it.
ALTER TABLE employer_profiles
  ADD COLUMN street_address text CHECK (char_length(street_address) <= 200),
  ADD COLUMN hiring_hours   text CHECK (char_length(hiring_hours) <= 200),
  ADD COLUMN show_phone     boolean NOT NULL DEFAULT false,
  ADD COLUMN show_email     boolean NOT NULL DEFAULT false,
  ADD COLUMN show_address   boolean NOT NULL DEFAULT false;
