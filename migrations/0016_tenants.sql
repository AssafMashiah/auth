-- A tenant is a customer of the service: a group of projects, and the admins who run them.
-- An admin or a project without a tenant belongs to the service itself, as every one did before.
CREATE TABLE IF NOT EXISTS tenants (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    max_projects INTEGER NOT NULL DEFAULT 3,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP
);

ALTER TABLE projects ADD COLUMN tenant_id TEXT REFERENCES tenants(id);
ALTER TABLE admin_users ADD COLUMN tenant_id TEXT REFERENCES tenants(id);

CREATE INDEX IF NOT EXISTS idx_projects_tenant ON projects(tenant_id);
CREATE INDEX IF NOT EXISTS idx_admin_users_tenant ON admin_users(tenant_id);
