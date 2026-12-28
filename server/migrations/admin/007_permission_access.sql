-- Each permission an Admin has is either "view" (look only) or "edit" (look and change).
-- Permissions given before this existed allowed changes, so they stay "edit".
ALTER TABLE admin_permissions ADD COLUMN IF NOT EXISTS access text NOT NULL DEFAULT 'edit';
DO $$ BEGIN
  ALTER TABLE admin_permissions ADD CONSTRAINT admin_permissions_access_check CHECK (access IN ('view', 'edit'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
