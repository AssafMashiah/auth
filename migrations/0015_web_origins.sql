-- The web addresses that may call the sign-in routes of one project from a browser: a JSON array of
-- origins. They count next to CLIENT_ORIGINS, which the Worker holds for every project.
ALTER TABLE projects ADD COLUMN web_origins TEXT;

-- Following the audit log asks for what is new every few seconds. Without this it reads the whole table.
CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs(created_at);
