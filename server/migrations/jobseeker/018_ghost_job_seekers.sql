-- Ghost job seekers: job seeker accounts run by Super Admins to find fraud (Admin → Ghost accounts), the job seeker
-- side of a ghost (an employer ghost can have a job seeker "twin", the same made-up person). A ghost cannot sign in
-- and gets no email. It is never shown in candidate search, on the map, in alerts or recommendations, except to the
-- employers a Super Admin chose (ghost_viewers): to each of them it appears near their own ZIP (location_id).
-- Its contact details are a Super Admin's own monitored email and phone, shown only when ghost_show_contact is on.
ALTER TABLE users ADD COLUMN IF NOT EXISTS is_ghost boolean NOT NULL DEFAULT false;
ALTER TABLE users ADD COLUMN IF NOT EXISTS ghost_contact_email text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS ghost_contact_phone text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS ghost_show_contact boolean NOT NULL DEFAULT false;
ALTER TABLE users ADD COLUMN IF NOT EXISTS ghost_twin_id uuid;   -- the employer ghost of the same person (Employer project)
CREATE INDEX IF NOT EXISTS users_ghost_idx ON users (id) WHERE is_ghost;

-- Employers (Employer project ids: no foreign key across projects) who may see a ghost job seeker, and where it seems
-- to be for each of them. hidden_at: the employer reported it, or a Super Admin took them off the list.
CREATE TABLE IF NOT EXISTS ghost_viewers (
  ghost_id      uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  viewer_id     uuid NOT NULL,
  location_id   bigint REFERENCES locations (id),
  added_by      uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  hidden_at     timestamptz,
  hidden_reason text CHECK (hidden_reason IN ('reported', 'admin')),
  PRIMARY KEY (ghost_id, viewer_id)
);
CREATE INDEX IF NOT EXISTS ghost_viewers_viewer_idx ON ghost_viewers (viewer_id) WHERE hidden_at IS NULL;
