-- Deleting accounts.
-- Members: the account row stays in the registry as state 'deleted' (no email or phone kept), so the audit log, admin
-- actions and fraud history still point at it. 'deleting' marks a deletion that has started but not finished in
-- every project; pressing Delete again finishes it.
-- Administrators: the row stays as status 'deleted' (sign-in, permissions and email removed) so the audit log keeps
-- saying who did what.
ALTER TABLE accounts DROP CONSTRAINT IF EXISTS accounts_state_check;
ALTER TABLE accounts ADD CONSTRAINT accounts_state_check CHECK (state IN ('pending', 'active', 'released', 'deleting', 'deleted'));
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS deleted_at timestamptz;

ALTER TABLE account_actions DROP CONSTRAINT IF EXISTS account_actions_action_check;
ALTER TABLE account_actions ADD CONSTRAINT account_actions_action_check
  CHECK (action IN ('suspend', 'ban', 'restore', 'revoke_sessions', 'require_verification', 'delete'));

ALTER TABLE admin_users DROP CONSTRAINT IF EXISTS admin_users_status_check;
ALTER TABLE admin_users ADD CONSTRAINT admin_users_status_check CHECK (status IN ('active', 'suspended', 'deleted'));
ALTER TABLE admin_users ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
ALTER TABLE admin_users ADD COLUMN IF NOT EXISTS deleted_by uuid REFERENCES admin_users (id) ON DELETE SET NULL;
