-- Migration: 0007_apple_grants
-- Description: The grant at Apple, and the codes that may be used once.
--
-- When a member authorizes an app with Apple, Apple hands the app an authorization code. The code
-- may be used once: exchanging it for a refresh token is what lets the service end the grant at
-- Apple later, when the member disconnects Apple or deletes the account.
--
-- apple_grants holds one row per Apple subject in a project: the refresh token (encrypted at
-- rest), the state of the grant at Apple and when it ended.
--
-- used_authorization_codes holds the hash of every code that was used, so a code that was captured
-- cannot be used a second time. Only the hash is kept; the raw code never reaches the database.

CREATE TABLE IF NOT EXISTS apple_grants (
    id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
    project_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    provider_sub TEXT NOT NULL,
    -- The Apple refresh token, encrypted. Never the raw value.
    refresh_token TEXT,
    client_id TEXT,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    -- The moment Apple confirmed the revocation. Null until then.
    ended_at TEXT,
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'ended', 'not_configured')),
    -- Why the grant is not ended, in words a member may read. Null when it is ended.
    detail TEXT,

    -- One Apple subject holds one grant in one project.
    UNIQUE(project_id, provider_sub)
);

CREATE INDEX IF NOT EXISTS idx_apple_grants_user
    ON apple_grants(project_id, user_id);

CREATE TABLE IF NOT EXISTS used_authorization_codes (
    code_hash TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    used_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_used_authorization_codes_used_at
    ON used_authorization_codes(used_at);
