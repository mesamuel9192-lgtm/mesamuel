-- A link to the caregiver's resume (Google Drive, Dropbox, LinkedIn...), instead of an uploaded PDF.
-- Shown only to employers the caregiver applied to or was invited by (same rule as documents).
ALTER TABLE caregiver_profiles ADD COLUMN IF NOT EXISTS resume_url text CHECK (resume_url IS NULL OR (length(resume_url) <= 500 AND resume_url LIKE 'https://%'));

-- availability may now be { "tz": "America/Chicago", "days": { "mon": [{ "from": "09:00", "to": "17:00" }] } }
-- (older profiles keep { "mon": ["morning"] }); see zAvailability in src/lib/http.js.
COMMENT ON COLUMN caregiver_profiles.availability IS 'Weekly availability: {tz, days: {mon: [{from, to}]}} or the older {mon: [shift]} grid';
