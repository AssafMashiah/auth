import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ProviderIdentityService } from '../../src/services/provider-identity-service';
import { hashNonce, SignInNonceService } from '../../src/services/sign-in-nonce-service';
import type { Env } from '../../src/types';

/**
 * The provider identities and the sign-in nonces, against a real SQLite database built from the
 * migrations.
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

const USER_TABLE = 'calisthenics_care_users';

const USER_TABLE_DDL = `
  CREATE TABLE ${USER_TABLE} (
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
    last_login_at TEXT
  );
`;

describe('ProviderIdentityService', () => {
  let sqlite: DatabaseSync;
  let env: Env;
  const service = new ProviderIdentityService();

  const insertUser = (id: string, email: string) => {
    sqlite.prepare(
      `INSERT INTO ${USER_TABLE} (id, email, email_verified, status) VALUES (?, ?, 1, 'active')`
    ).run(id, email);
  };

  beforeEach(() => {
    sqlite = new DatabaseSync(':memory:');
    for (const file of readdirSync('migrations').filter(name => name.endsWith('.sql')).sort()) {
      sqlite.exec(readFileSync(join('migrations', file), 'utf8'));
    }
    sqlite.exec(USER_TABLE_DDL);
    insertUser('user-1', 'member@example.com');
    insertUser('user-2', 'other@example.com');
    env = { DB: d1(sqlite) } as unknown as Env;
  });
  afterEach(() => sqlite.close());

  it('links an identity to an account and finds it again', async () => {
    const linked = await service.link(env, 'calisthenics_care', 'user-1', 'apple', 'apple-sub-1', {
      email: 'member@example.com',
      emailVerified: true,
    });

    expect(linked.provider).toBe('apple');
    expect(linked.providerUserId).toBe('apple-sub-1');
    expect(linked.userId).toBe('user-1');
    expect(linked.emailVerified).toBe(true);
    expect(linked.linkedAt).toBeTruthy();

    const found = await service.findByProvider(env, 'calisthenics_care', 'apple', 'apple-sub-1');
    expect(found?.id).toBe(linked.id);
  });

  it('linking the same identity again only refreshes what the provider shared', async () => {
    await service.link(env, 'calisthenics_care', 'user-1', 'apple', 'apple-sub-1', { email: 'member@example.com' });
    const again = await service.link(env, 'calisthenics_care', 'user-1', 'apple', 'apple-sub-1', {
      email: 'member@example.com',
      emailVerified: true,
      rawUserData: '{"name":"Member"}',
    });

    expect(again.rawUserData).toBe('{"name":"Member"}');
    expect(again.emailVerified).toBe(true);
    const rows = sqlite.prepare(`SELECT id FROM provider_identities`).all() as any[];
    expect(rows).toHaveLength(1);
  });

  it('refuses an identity that already belongs to another account', async () => {
    await service.link(env, 'calisthenics_care', 'user-1', 'apple', 'apple-sub-1');

    await expect(service.link(env, 'calisthenics_care', 'user-2', 'apple', 'apple-sub-1'))
      .rejects.toThrow(/already connected to another account/);
  });

  it('refuses a second identity of the same provider on one account', async () => {
    await service.link(env, 'calisthenics_care', 'user-1', 'apple', 'apple-sub-1');

    await expect(service.link(env, 'calisthenics_care', 'user-1', 'apple', 'another-apple-sub'))
      .rejects.toThrow(/already connected to a different Apple account/);
  });

  it('replaces the identity of a provider that gave the same address a new id, when it is allowed', async () => {
    await service.link(env, 'calisthenics_care', 'user-1', 'google', 'google-sub-1', { email: 'member@example.com' });

    await service.link(env, 'calisthenics_care', 'user-1', 'google', 'google-sub-2', { email: 'member@example.com' }, true);

    const identities = await service.list(env, 'calisthenics_care', 'user-1');
    expect(identities).toHaveLength(1);
    expect(identities[0].providerUserId).toBe('google-sub-2');
  });

  it('holds several providers of one account at once', async () => {
    await service.link(env, 'calisthenics_care', 'user-1', 'google', 'google-sub-1', { email: 'member@example.com' });
    await service.link(env, 'calisthenics_care', 'user-1', 'apple', 'apple-sub-1', { email: 'member@example.com' });

    const identities = await service.list(env, 'calisthenics_care', 'user-1');
    expect(identities.map(identity => identity.provider).sort()).toEqual(['apple', 'google']);

    const byUser = await service.listForUsers(env, 'calisthenics_care', ['user-1', 'user-2']);
    expect(byUser.get('user-1')).toHaveLength(2);
    expect(byUser.get('user-2')).toBeUndefined();
  });

  it('finds the account of a provider id', async () => {
    await service.link(env, 'calisthenics_care', 'user-1', 'apple', 'apple-sub-1');

    const user = await service.findUserByProvider(env, 'calisthenics_care', USER_TABLE, 'apple', 'apple-sub-1');
    expect(user?.email).toBe('member@example.com');
    expect(await service.findUserByProvider(env, 'calisthenics_care', USER_TABLE, 'apple', 'unknown')).toBeNull();
  });

  it('removes one way in and every way in of an account', async () => {
    await service.link(env, 'calisthenics_care', 'user-1', 'google', 'google-sub-1');
    await service.link(env, 'calisthenics_care', 'user-1', 'apple', 'apple-sub-1');

    expect(await service.remove(env, 'calisthenics_care', 'user-1', 'google')).toBe(true);
    expect(await service.remove(env, 'calisthenics_care', 'user-1', 'google')).toBe(false);
    expect(await service.list(env, 'calisthenics_care', 'user-1')).toHaveLength(1);

    expect(await service.removeAll(env, 'calisthenics_care', 'user-1')).toBe(1);
    expect(await service.list(env, 'calisthenics_care', 'user-1')).toHaveLength(0);
  });

  it('counts the password and the other providers as ways in', async () => {
    const user = { id: 'user-1', passwordHash: null };
    await service.link(env, 'calisthenics_care', 'user-1', 'google', 'google-sub-1');

    // Google is the only way in, so taking it away would lock the account out.
    expect(await service.hasWayInBesides(env, 'calisthenics_care', user, 'google')).toBe(false);

    await service.link(env, 'calisthenics_care', 'user-1', 'apple', 'apple-sub-1');
    expect(await service.hasWayInBesides(env, 'calisthenics_care', user, 'apple')).toBe(true);

    await service.removeAll(env, 'calisthenics_care', 'user-1');
    expect(await service.hasWayInBesides(env, 'calisthenics_care', user, 'apple')).toBe(false);

    // The password counts as a way in.
    expect(await service.hasWayInBesides(env, 'calisthenics_care', { id: 'user-1', passwordHash: 'hash' }, 'apple'))
      .toBe(true);
  });
});

describe('SignInNonceService', () => {
  let sqlite: DatabaseSync;
  let env: Env;
  const service = new SignInNonceService();

  beforeEach(() => {
    sqlite = new DatabaseSync(':memory:');
    for (const file of readdirSync('migrations').filter(name => name.endsWith('.sql')).sort()) {
      sqlite.exec(readFileSync(join('migrations', file), 'utf8'));
    }
    env = { DB: d1(sqlite) } as unknown as Env;
  });
  afterEach(() => sqlite.close());

  it('hashes a nonce the way Apple is asked to', async () => {
    const hash = await hashNonce('a-raw-nonce');
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(await hashNonce('a-raw-nonce')).toBe(hash);
    expect(await hashNonce('another-nonce')).not.toBe(hash);
  });

  it('takes a nonce once and refuses it the second time', async () => {
    const hash = await hashNonce('a-raw-nonce');

    await service.consume(env, 'calisthenics_care', 'apple', hash);

    await expect(service.consume(env, 'calisthenics_care', 'apple', hash))
      .rejects.toThrow(/already been used/);
    const rows = sqlite.prepare(`SELECT nonce_hash, project_id, provider FROM used_nonces`).all() as any[];
    expect(rows).toHaveLength(1);
    expect(rows[0].project_id).toBe('calisthenics_care');
    // Only the hash is kept, never the raw value.
    expect(JSON.stringify(rows)).not.toContain('a-raw-nonce');
  });
});
