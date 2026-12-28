-- Messages from the company site's Contact page (com.skiledjob.com/contact): people who want to work or collaborate
-- with SkiledJob. Kept in the Admin project because they are about the company itself, not the job board, and they hold
-- personal details (LinkedIn profile, citizenship). Only Super Admins read them (Admin → Company messages).
CREATE TABLE company_messages (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  created_at    timestamptz NOT NULL DEFAULT now(),
  full_name     text NOT NULL CHECK (length(full_name) BETWEEN 2 AND 120),
  email         text NOT NULL CHECK (length(email) BETWEEN 3 AND 254),
  country       text NOT NULL CHECK (length(country) BETWEEN 2 AND 80),
  citizenship   text NOT NULL CHECK (length(citizenship) BETWEEN 2 AND 80),
  linkedin_url  text NOT NULL CHECK (length(linkedin_url) <= 300),
  time_zone     text NOT NULL CHECK (length(time_zone) <= 64),
  best_time     text CHECK (length(best_time) <= 200),
  about         text NOT NULL CHECK (length(about) BETWEEN 20 AND 4000),
  approach      text NOT NULL CHECK (length(approach) BETWEEN 20 AND 4000),
  agreed        boolean NOT NULL CHECK (agreed),
  ip            inet,
  user_agent    text CHECK (length(user_agent) <= 300),
  status        text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'read', 'replied', 'archived')),
  handled_by    uuid REFERENCES admin_users (id) ON DELETE SET NULL,
  handled_at    timestamptz
);
CREATE INDEX company_messages_status_idx ON company_messages (status, created_at DESC);
CREATE INDEX company_messages_ip_idx ON company_messages (ip, created_at DESC);
