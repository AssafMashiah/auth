-- Provider identities backfill.
--
-- The provider identity of an account used to live in three columns of the per-project user
-- table (oauth_provider, oauth_provider_user_id, oauth_raw_user_data), so an account could hold
-- only one provider. The identities now live in the shared provider_identities table.
--
-- HOW TO RUN
--   1. Apply the migration first, with the owner's approval:
--        wrangler d1 migrations apply DB --remote
--   2. Read the preflight below and check that the live user table names are the ones written in
--      the copy. The generated name is <projectId>_users; the preflight is how the owner confirms
--      the name that is really in the database. If a name differs, change it in the copy.
--   3. Run this file by hand, with the owner's approval:
--        wrangler d1 execute DB --remote --file=scripts/repairs/provider-identities-backfill.sql
--
-- SAFE TO RUN TWICE: the rows are copied with INSERT OR IGNORE, so a second run adds nothing and
-- changes nothing.
--
-- The old columns are left in place. Dropping a column safely on D1 is a separate, checked step;
-- until then nothing reads or writes them.

-- ===== Preflight (read-only) =====
-- The live name of every project's user table. The copy below uses these names.
SELECT id, user_table_name
FROM projects
ORDER BY id;

-- How many accounts hold a provider identity in each project.
SELECT COUNT(*) AS rows_with_a_provider
FROM calisthenics_care_users
WHERE oauth_provider IS NOT NULL;

SELECT COUNT(*) AS rows_with_a_provider
FROM marginalia_users
WHERE oauth_provider IS NOT NULL;

SELECT COUNT(*) AS rows_with_a_provider
FROM building_is_art_admin_users
WHERE oauth_provider IS NOT NULL;

SELECT COUNT(*) AS rows_with_a_provider
FROM story_writer_users
WHERE oauth_provider IS NOT NULL;

-- ===== The copy =====
-- linked_at takes the account's created_at: the old columns kept no link time, and the account
-- was made at that moment.
INSERT OR IGNORE INTO provider_identities
    (project_id, user_id, provider, provider_user_id, raw_user_data, email, email_verified, linked_at)
SELECT
    'calisthenics_care',
    id,
    oauth_provider,
    oauth_provider_user_id,
    oauth_raw_user_data,
    email,
    email_verified,
    created_at
FROM calisthenics_care_users
WHERE oauth_provider IS NOT NULL
  AND oauth_provider_user_id IS NOT NULL;

INSERT OR IGNORE INTO provider_identities
    (project_id, user_id, provider, provider_user_id, raw_user_data, email, email_verified, linked_at)
SELECT
    'marginalia',
    id,
    oauth_provider,
    oauth_provider_user_id,
    oauth_raw_user_data,
    email,
    email_verified,
    created_at
FROM marginalia_users
WHERE oauth_provider IS NOT NULL
  AND oauth_provider_user_id IS NOT NULL;

INSERT OR IGNORE INTO provider_identities
    (project_id, user_id, provider, provider_user_id, raw_user_data, email, email_verified, linked_at)
SELECT
    'building_is_art_admin',
    id,
    oauth_provider,
    oauth_provider_user_id,
    oauth_raw_user_data,
    email,
    email_verified,
    created_at
FROM building_is_art_admin_users
WHERE oauth_provider IS NOT NULL
  AND oauth_provider_user_id IS NOT NULL;

INSERT OR IGNORE INTO provider_identities
    (project_id, user_id, provider, provider_user_id, raw_user_data, email, email_verified, linked_at)
SELECT
    'story_writer',
    id,
    oauth_provider,
    oauth_provider_user_id,
    oauth_raw_user_data,
    email,
    email_verified,
    created_at
FROM story_writer_users
WHERE oauth_provider IS NOT NULL
  AND oauth_provider_user_id IS NOT NULL;

-- ===== Postflight (read-only) =====
-- Every identity that is now in the shared table.
SELECT project_id, provider, COUNT(*) AS identities
FROM provider_identities
GROUP BY project_id, provider
ORDER BY project_id, provider;

-- The accounts that hold an identity in the new table.
SELECT COUNT(*) AS accounts_with_an_identity
FROM provider_identities;

-- The old columns still hold their copy. They are read by nobody and are emptied when an
-- account is deleted.
SELECT COUNT(*) AS rows_left_in_the_old_columns
FROM calisthenics_care_users
WHERE oauth_provider IS NOT NULL;

SELECT COUNT(*) AS rows_left_in_the_old_columns
FROM marginalia_users
WHERE oauth_provider IS NOT NULL;

SELECT COUNT(*) AS rows_left_in_the_old_columns
FROM building_is_art_admin_users
WHERE oauth_provider IS NOT NULL;

SELECT COUNT(*) AS rows_left_in_the_old_columns
FROM story_writer_users
WHERE oauth_provider IS NOT NULL;
