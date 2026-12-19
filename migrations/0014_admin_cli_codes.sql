-- One-time codes that sign the CLI in. An admin approves in the browser, and the CLI trades the code for
-- a token within a few minutes. Only the hash of a code is kept, and a code goes away when it is used.
CREATE TABLE IF NOT EXISTS admin_cli_codes (
    code_hash TEXT PRIMARY KEY,
    admin_user_id TEXT NOT NULL REFERENCES admin_users(id) ON DELETE CASCADE,
    challenge TEXT NOT NULL,
    name TEXT NOT NULL,
    scope TEXT NOT NULL CHECK (scope IN ('read', 'write')),
    project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
    expires_in_days INTEGER NOT NULL,
    expires_at TEXT NOT NULL
);
