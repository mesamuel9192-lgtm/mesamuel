-- Site traffic for the admin dashboard: page views and clicks, with the visitor's IP address.
-- visitor: a random id kept in the visitor's browser (first-party, this site only).
-- user_id/role: set when the visitor is signed in. Kept for 90 days (maintenance deletes older rows).
CREATE TABLE site_events (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at         timestamptz NOT NULL DEFAULT now(),
  kind       text NOT NULL CHECK (kind IN ('view', 'click')),
  path       text NOT NULL CHECK (length(path) <= 300),
  target     text CHECK (length(target) <= 200),
  visitor    text NOT NULL CHECK (length(visitor) <= 40),
  user_id    uuid,
  role       text,
  ip         inet,
  country    text,
  region     text,
  city       text,
  referrer   text CHECK (length(referrer) <= 300),
  user_agent text CHECK (length(user_agent) <= 300)
);
CREATE INDEX site_events_at_idx ON site_events (at DESC);
CREATE INDEX site_events_ip_idx ON site_events (ip, at DESC);
