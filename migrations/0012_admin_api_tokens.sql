-- Tokens that let the CLI and other tools call the admin API without a browser session.
-- Only the hash of a token is kept. A token limited to a project goes away with that project:
-- clearing project_id instead would turn it into a token for every project.
CREATE TABLE IF NOT EXISTS admin_api_tokens (
    id TEXT PRIMARY KEY,
    admin_user_id TEXT NOT NULL REFERENCES admin_users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    scope TEXT NOT NULL CHECK (scope IN ('read', 'write')),
    project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
    expires_at TEXT NOT NULL,
    last_used_at TEXT,
    revoked_at TEXT,
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_admin_api_tokens_admin ON admin_api_tokens(admin_user_id);
