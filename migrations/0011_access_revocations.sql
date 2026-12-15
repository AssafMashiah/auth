CREATE TABLE IF NOT EXISTS access_revocations (
  project_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  revoked_through INTEGER NOT NULL,
  PRIMARY KEY (project_id, user_id)
);
