-- Migration: 0008_apple_grant_audit_events
-- Description: The audit log learns two event kinds: the grant at Apple ended, and the grant at
-- Apple did not end.
--
-- When an account that holds an Apple way in goes, the service tries to end the grant at Apple.
-- The outcome is written down, so the record says whether the grant at Apple really ended or is
-- still open. The refresh token and the authorization code are never part of the event.
--
-- SQLite cannot change a CHECK in place, so the table is recreated as in
-- 0004_account_management. Every existing row and kind is kept.

CREATE TABLE IF NOT EXISTS audit_logs__new (
    id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
    project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,

    -- Event details
    event_type TEXT NOT NULL CHECK (event_type IN (
        'user_created', 'user_login', 'user_logout', 'user_deleted',
        'password_changed', 'email_verified', 'oauth_linked', 'oauth_unlinked',
        'admin_action', 'project_created', 'project_updated', 'project_deleted',
        'oauth_provider_added', 'oauth_provider_updated', 'oauth_provider_removed',
        'suspicious_activity', 'rate_limit_triggered', 'account_locked',
        'email_confirmation_requested', 'email_confirmed', 'email_confirmation_failed',
        'password_reset_requested', 'password_reset_completed',
        'email_changed', 'email_change_requested',
        'apple_grant_ended', 'apple_grant_not_ended',
        'supabase_import_started', 'supabase_import_completed',
        'supabase_import_failed', 'supabase_import_batch_failed'
    )),
    event_status TEXT DEFAULT 'success' CHECK (event_status IN ('success', 'failure', 'warning')),

    -- Actors
    user_id TEXT,
    admin_user_id TEXT,

    -- Event context
    ip_address TEXT,
    user_agent TEXT,
    event_data TEXT,

    -- Timestamp
    created_at TEXT DEFAULT CURRENT_TIMESTAMP
);

INSERT OR IGNORE INTO audit_logs__new
    (id, project_id, event_type, event_status, user_id, admin_user_id, ip_address, user_agent, event_data, created_at)
SELECT id, project_id, event_type, event_status, user_id, admin_user_id, ip_address, user_agent, event_data, created_at
FROM audit_logs;

DROP TABLE audit_logs;
ALTER TABLE audit_logs__new RENAME TO audit_logs;

CREATE INDEX IF NOT EXISTS idx_audit_logs_project_created
    ON audit_logs(project_id, created_at);
CREATE INDEX IF NOT EXISTS idx_audit_logs_event_type
    ON audit_logs(event_type, created_at);
CREATE INDEX IF NOT EXISTS idx_audit_logs_user
    ON audit_logs(user_id, created_at) WHERE user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_audit_logs_admin
    ON audit_logs(admin_user_id, created_at) WHERE admin_user_id IS NOT NULL;
