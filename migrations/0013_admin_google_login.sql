-- The Google account an admin signs in with. It is Google's own id of the account ("sub"), which stays
-- the same when the address changes and is never given to somebody else.
ALTER TABLE admin_users ADD COLUMN google_sub TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_admin_users_google_sub
    ON admin_users(google_sub) WHERE google_sub IS NOT NULL;
