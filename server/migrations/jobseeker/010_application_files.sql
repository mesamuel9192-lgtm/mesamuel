-- Easy Apply: a saved copy of the resume sent with an application (kind 'application'). It is not listed in the
-- profile, so deleting or replacing the profile resume never changes what an employer received.
ALTER TABLE files DROP CONSTRAINT IF EXISTS files_kind_check;
ALTER TABLE files ADD CONSTRAINT files_kind_check CHECK (kind IN ('photo', 'resume', 'document', 'application'));
