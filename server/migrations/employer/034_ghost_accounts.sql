-- Ghost accounts: employer accounts run by Super Admins to find fraud (Admin → Ghost accounts). A ghost cannot sign in
-- and gets no email. It and its jobs are never shown in search, on the map, in lists or counts, or on employer pages:
-- a ghost's job is seen only by the members a Super Admin invites to it, and is hidden again from anyone who reports it.
ALTER TABLE users ADD COLUMN IF NOT EXISTS is_ghost boolean NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS users_ghost_idx ON users (id) WHERE is_ghost;

-- Members a ghost is hidden from (they reported it, or a Super Admin hid it). viewer_id is a job seeker account
-- (Job Seeker project): no foreign key across projects.
CREATE TABLE IF NOT EXISTS ghost_hidden (
  ghost_id   uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  viewer_id  uuid NOT NULL,
  reason     text NOT NULL CHECK (reason IN ('reported', 'admin')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (ghost_id, viewer_id)
);
CREATE INDEX IF NOT EXISTS ghost_hidden_viewer_idx ON ghost_hidden (viewer_id);
