-- Migration: 0006_used_nonces
-- Description: One sign-in nonce, one use.
--
-- The iPhone app makes a fresh random nonce for every Sign in with Apple attempt and sends the raw
-- value next to the identity token; the token carries the SHA-256 hash of it. A nonce that has
-- been used once may not be used again, so an identity token that is replayed is refused.
--
-- Only the hash is kept. The raw value never reaches the database.
--
-- The table grows by one row per sign-in. Rows older than the longest lifetime of an identity
-- token (minutes) have no use left and may be deleted from time to time; the index on used_at
-- is there for that.

CREATE TABLE IF NOT EXISTS used_nonces (
    nonce_hash TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    provider TEXT NOT NULL,
    used_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_used_nonces_used_at
    ON used_nonces(used_at);
