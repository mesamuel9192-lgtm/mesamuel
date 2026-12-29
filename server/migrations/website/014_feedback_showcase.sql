-- Feedback on the home page ("What people say"): only messages whose sender ticked "SkiledJob may show my feedback
-- on the site", and only after an admin chooses them. showcase_name is the name shown (a first name, or nothing).
ALTER TABLE feedback ADD COLUMN IF NOT EXISTS may_publish boolean NOT NULL DEFAULT false;
ALTER TABLE feedback ADD COLUMN IF NOT EXISTS showcase_at timestamptz;
ALTER TABLE feedback ADD COLUMN IF NOT EXISTS showcase_name text CHECK (length(showcase_name) <= 40);
ALTER TABLE feedback ADD COLUMN IF NOT EXISTS showcase_by uuid;
CREATE INDEX IF NOT EXISTS feedback_showcase_idx ON feedback (showcase_at DESC) WHERE showcase_at IS NOT NULL;
