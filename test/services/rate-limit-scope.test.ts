import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { rateLimitService } from '../../src/services/rate-limit-service';
import type { Env } from '../../src/types';

/**
 * Who a rate limit counts.
 *
 * The rules are one per kind and one per project: "an address may not fail three times in five
 * minutes" and "an address on the network may not fail five times in a minute". A rule about one
 * address must never be applied to the whole project, or one member's wrong password locks every
 * other member out of signing in. And a failure of one kind must not block another kind: a wrong
 * password says nothing about a provider sign-in.
 *
 * These tests use a real SQLite database, as the service does in production.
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

describe('who a rate limit counts', () => {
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
    // The rules this project really has: three failures for one address in five minutes, five for
    // one network address in a minute.
    sqlite.prepare(
      `INSERT INTO rate_limit_rules (project_id, rule_type, window_seconds, max_attempts, block_duration_seconds, enabled)
       VALUES (?, 'per_email', 300, 3, 900, 1)`
    ).run(PROJECT_ID);
    sqlite.prepare(
      `INSERT INTO rate_limit_rules (project_id, rule_type, window_seconds, max_attempts, block_duration_seconds, enabled)
       VALUES (?, 'per_ip', 60, 5, 300, 1)`
    ).run(PROJECT_ID);
    env = { DB: d1(sqlite) } as unknown as Env;
  });

  const fail = (attemptType: string, ip: string, email: string | undefined) =>
    rateLimitService.recordAttempt(env, PROJECT_ID, attemptType as any, ip, email, false, undefined, 'no');

  it('does not let one member\'s wrong password lock another member out of a provider sign-in', async () => {
    // Three wrong passwords, for one member, from one place.
    for (let i = 0; i < 3; i++) { await fail('login', '203.0.113.9', 'member-a@example.com'); }

    // A different member, on a different place, signing in with Apple.
    await expect(rateLimitService.checkRateLimit(env, PROJECT_ID, 'oauth', '203.0.113.1'))
      .resolves.toBeUndefined();
  });

  it('does not let a wrong password block the same member\'s provider sign-in', async () => {
    for (let i = 0; i < 3; i++) { await fail('login', '203.0.113.1', 'member-a@example.com'); }

    await expect(rateLimitService.checkRateLimit(env, PROJECT_ID, 'oauth', '203.0.113.1'))
      .resolves.toBeUndefined();
  });

  it('still holds a provider sign-in to its own failures', async () => {
    for (let i = 0; i < 3; i++) { await fail('oauth', '203.0.113.1', undefined); }

    await expect(rateLimitService.checkRateLimit(env, PROJECT_ID, 'oauth', '203.0.113.1'))
      .rejects.toThrow(/Rate limit/);
  });

  it('still holds a password sign-in to the address', async () => {
    for (let i = 0; i < 3; i++) { await fail('login', '203.0.113.9', 'member-a@example.com'); }

    await expect(rateLimitService.checkRateLimit(env, PROJECT_ID, 'login', '203.0.113.9', 'member-a@example.com'))
      .rejects.toThrow(/Rate limit/);
  });

  it('does not let one member\'s wrong password lock another member out of a password sign-in', async () => {
    for (let i = 0; i < 3; i++) { await fail('login', '203.0.113.9', 'member-a@example.com'); }

    await expect(rateLimitService.checkRateLimit(env, PROJECT_ID, 'login', '203.0.113.1', 'member-b@example.com'))
      .resolves.toBeUndefined();
  });

  it('does not let a provider sign-in block a password sign-in', async () => {
    for (let i = 0; i < 3; i++) { await fail('oauth', '203.0.113.9', undefined); }

    await expect(rateLimitService.checkRateLimit(env, PROJECT_ID, 'login', '203.0.113.1', 'member-b@example.com'))
      .resolves.toBeUndefined();
  });

  it('holds the rule to the caller\'s own address when the route does not know one', async () => {
    // Three failed provider sign-ins from one place.
    for (let i = 0; i < 3; i++) { await fail('oauth', '203.0.113.1', undefined); }

    await expect(rateLimitService.checkRateLimit(env, PROJECT_ID, 'oauth', '203.0.113.1'))
      .rejects.toThrow(/Rate limit/);
  });

  it('never counts the whole project when the route does not know the address', async () => {
    // Three failed provider sign-ins from somewhere else.
    for (let i = 0; i < 3; i++) { await fail('oauth', '203.0.113.9', undefined); }

    await expect(rateLimitService.checkRateLimit(env, PROJECT_ID, 'oauth', '203.0.113.1'))
      .resolves.toBeUndefined();
  });
});
