-- Migration: 0005_provider_identities
-- Description: One account, many ways in.
--
-- The per-project user tables (their names are dynamic: calisthenics_care_users, marginalia_users)
-- used to hold the provider identity in three single columns: oauth_provider,
-- oauth_provider_user_id and oauth_raw_user_data. One account could therefore hold only one
-- provider, so Google and Apple could never reach the same account.
--
-- provider_identities is a shared table with a project_id column, because a migration cannot touch
-- the per-project user tables: their names are dynamic.
--
-- The old columns stay in the per-project table DDL for now. Dropping a column safely on D1 is a
-- separate, checked step. Nothing writes or reads them any more;
-- scripts/repairs/provider-identities-backfill.sql copies what is in them into this table, and the
-- account deletion flow empties them.

CREATE TABLE IF NOT EXISTS provider_identities (
    id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
    project_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    provider TEXT NOT NULL,
    provider_user_id TEXT NOT NULL,
    raw_user_data TEXT,
    email TEXT,
    email_verified INTEGER DEFAULT 0,
    linked_at TEXT DEFAULT CURRENT_TIMESTAMP,

    -- One provider id belongs to one account in one project.
    UNIQUE(project_id, provider, provider_user_id),
    -- One account holds one identity per provider.
    UNIQUE(project_id, user_id, provider)
);

CREATE INDEX IF NOT EXISTS idx_provider_identities_lookup
    ON provider_identities(project_id, provider, provider_user_id);

CREATE INDEX IF NOT EXISTS idx_provider_identities_user
    ON provider_identities(project_id, user_id);
