import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { rateLimitService } from '../../src/services/rate-limit-service';
import type { Env } from '../../src/types';

/**
 * The window of a rate limit is compared with a stored time. The database writes its own time as
 * `YYYY-MM-DD HH:MM:SS`, so a window written in another shape never matches and no limit ever
 * holds. These tests use a real SQLite database, as the service does in production.
 */
function d1(sqlite: DatabaseSync) {
  return {
    prepare(sql: string) {
      const statement = sqlite.prepare(sql);
      let params: SQLInputValue[] = [];
      return {
        bind(...values: SQLInputValue[]) { params = values; return this; },
        async run() { return { success: true, meta: statement.run(...params) }; },
        async all() { return { results: statement.all(...params) }; },
        async first() { return statement.get(...params) ?? null; },
        async raw() {
          statement.setReturnArrays(true);
          return statement.all(...params);
        },
      };
    },
  };
}

const PROJECT_ID = 'calisthenics_care';

describe('the window of a rate limit', () => {
  let sqlite: DatabaseSync;
  let env: Env;

  beforeEach(() => {
    sqlite = new DatabaseSync(':memory:');
    for (const file of readdirSync('migrations').filter(name => name.endsWith('.sql')).sort()) {
      sqlite.exec(readFileSync(join('migrations', file), 'utf8'));
    }
    sqlite.prepare(
      `INSERT INTO projects (id, name, jwt_secret, user_table_name, site_url, redirect_urls)
       VALUES (?, 'Calisthenics Care', 'fixture-jwt', 'calisthenics_care_users', 'https://health.sharpthought.app', '[]')`
    ).run(PROJECT_ID);
    sqlite.prepare(
      `INSERT INTO rate_limit_rules (project_id, rule_type, window_seconds, max_attempts, block_duration_seconds, enabled)
       VALUES (?, 'per_ip', 300, 2, 300, 1)`
    ).run(PROJECT_ID);
    env = { DB: d1(sqlite) } as unknown as Env;
  });

  const fail = (ip: string) =>
    rateLimitService.recordAttempt(env, PROJECT_ID, 'oauth', ip, 'member@example.com', false, undefined, 'no');

  it('counts the failures the database itself wrote', async () => {
    await fail('203.0.113.1');
    await fail('203.0.113.1');

    await expect(rateLimitService.checkRateLimit(env, PROJECT_ID, 'oauth', '203.0.113.1')).rejects.toThrow(/Rate limit/);
  });

  it('leaves another address alone', async () => {
    await fail('203.0.113.1');
    await fail('203.0.113.1');

    await expect(rateLimitService.checkRateLimit(env, PROJECT_ID, 'oauth', '203.0.113.2')).resolves.toBeUndefined();
  });

  it('forgets the failures that fall out of the window', async () => {
    await fail('203.0.113.1');
    await fail('203.0.113.1');
    // Both failures are older than the window of five minutes.
    sqlite.prepare(`UPDATE auth_attempts SET created_at = '2020-01-01 00:00:00' WHERE project_id = ?`).run(PROJECT_ID);

    await expect(rateLimitService.checkRateLimit(env, PROJECT_ID, 'oauth', '203.0.113.1')).resolves.toBeUndefined();
  });

  it('counts a failure written in the ISO shape too', async () => {
    const recent = new Date().toISOString();
    sqlite.prepare(
      `INSERT INTO auth_attempts (project_id, attempt_type, email, ip_address, success, failure_reason, created_at)
       VALUES (?, 'oauth', 'member@example.com', '203.0.113.3', 0, 'no', ?)`
    ).run(PROJECT_ID, recent);
    sqlite.prepare(
      `INSERT INTO auth_attempts (project_id, attempt_type, email, ip_address, success, failure_reason, created_at)
       VALUES (?, 'oauth', 'member@example.com', '203.0.113.3', 0, 'no', ?)`
    ).run(PROJECT_ID, recent);

    await expect(rateLimitService.checkRateLimit(env, PROJECT_ID, 'oauth', '203.0.113.3')).rejects.toThrow(/Rate limit/);
  });
});
