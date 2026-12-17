import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

/**
 * A D1 binding over a real SQLite database, for tests that run the whole service.
 */
export function d1(sqlite: DatabaseSync) {
  return {
    prepare(sql: string) {
      const statement = sqlite.prepare(sql);
      let params: SQLInputValue[] = [];
      return {
        bind(...values: SQLInputValue[]) {
          params = values;
          return this;
        },
        async run() { return { success: true, meta: statement.run(...params) }; },
        async all() { return { results: statement.all(...params) }; },
        async first() { return statement.get(...params) ?? null; },
        async raw() {
          statement.setReturnArrays(true);
          return statement.all(...params);
        },
      };
    },
    async exec(sql: string) {
      sqlite.exec(sql);
    },
    async batch(statements: { run(): Promise<unknown> }[]) {
      sqlite.exec('BEGIN');
      try {
        const results = [];
        for (const statement of statements) results.push(await statement.run());
        sqlite.exec('COMMIT');
        return results;
      } catch (error) {
        sqlite.exec('ROLLBACK');
        throw error;
      }
    },
  };
}

/** A fresh database with every migration applied. */
export function migratedDatabase(): DatabaseSync {
  const sqlite = new DatabaseSync(':memory:');
  const files = readdirSync('migrations')
    .filter(name => name.endsWith('.sql') && !name.startsWith('._'))
    .sort();
  for (const file of files) sqlite.exec(readFileSync(join('migrations', file), 'utf8'));
  return sqlite;
}

/** Add a project and its user table. */
export function insertProject(sqlite: DatabaseSync, id: string, name: string, jwtSecret = `${id}-jwt-secret`) {
  const table = `${id}_users`;
  sqlite.exec(`
    CREATE TABLE ${table} (
      id TEXT PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      email_verified INTEGER DEFAULT 0,
      phone TEXT,
      phone_verified INTEGER DEFAULT 0,
      password_hash TEXT,
      oauth_provider TEXT,
      oauth_provider_user_id TEXT,
      oauth_raw_user_data TEXT,
      display_name TEXT,
      avatar_url TEXT,
      metadata TEXT,
      status TEXT DEFAULT 'active' CHECK (status IN ('active','suspended','deleted')),
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      last_login_at TEXT,
      UNIQUE(oauth_provider, oauth_provider_user_id)
    );
  `);
  sqlite.prepare(
    `INSERT INTO projects (id, name, jwt_secret, user_table_name, site_url) VALUES (?, ?, ?, ?, 'https://app.example.com')`
  ).run(id, name, jwtSecret, table);
}
