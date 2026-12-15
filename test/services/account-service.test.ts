import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AccountService } from '../../src/services/account-service';
import { authService } from '../../src/services/auth-service';
import { emailService } from '../../src/services/email-service';
import { projectService } from '../../src/services/project-service';
import { recordGrant } from '../../src/services/apple-grant-service';
import { hashPassword, hashToken } from '../../src/utils/crypto';
import type { Env, Project, User } from '../../src/types';

/**
 * The member's own account surface, against a real SQLite database built from the migrations.
 * The email is the only thing mocked; everything else is the real service.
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
    /**
     * D1 runs a batch as one transaction: every statement of it, or none of them.
     */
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
    last_login_at TEXT,
    UNIQUE(oauth_provider, oauth_provider_user_id)
  );
`;

const project: Project = {
  id: 'calisthenics_care',
  name: 'Calisthenics Care',
  description: null,
  environment: 'production',
  jwtSecret: 'fixture-jwt',
  jwtAlgorithm: 'HS256',
  jwtExpirySeconds: 3600,
  refreshTokenExpirySeconds: 604800,
  enabled: true,
  userTableName: USER_TABLE,
  siteUrl: 'https://health.sharpthought.app',
  redirectUrls: null,
  createdAt: '2026-01-01 00:00:00',
  updatedAt: '2026-01-01 00:00:00',
  createdBy: null,
};

/** A .p8 key made for this test run; no credential is kept in the repository. */
let p8 = '';

beforeAll(async () => {
  const pair = (await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify'],
  )) as CryptoKeyPair;
  const pkcs8 = new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey));
  const body = btoa(String.fromCharCode(...pkcs8));
  p8 = `-----BEGIN PRIVATE KEY-----\n${body.match(/.{1,64}/g)!.join('\n')}\n-----END PRIVATE KEY-----\n`;
});

describe('AccountService', () => {
  let sqlite: DatabaseSync;
  let env: Env;
  const service = new AccountService();

  const insertUser = (overrides: Partial<User> = {}) => {
    const user: User = {
      id: 'user-1',
      email: 'member@example.com',
      emailVerified: true,
      phone: null,
      phoneVerified: false,
      passwordHash: null,
      displayName: 'Member',
      avatarUrl: null,
      metadata: null,
      status: 'active',
      createdAt: '2026-01-01 00:00:00',
      updatedAt: '2026-01-01 00:00:00',
      lastLoginAt: null,
      ...overrides,
    };
    sqlite.prepare(
      `INSERT INTO ${USER_TABLE}
       (id, email, email_verified, password_hash, display_name, status)
       VALUES (?, ?, ?, ?, ?, 'active')`
    ).run(
      user.id, user.email, user.emailVerified ? 1 : 0, user.passwordHash, user.displayName
    );
    return user;
  };

  /** A way in that is not a password, held in the shared provider_identities table. */
  const insertIdentity = (
    userId: string,
    provider: string,
    providerUserId: string,
    email = 'member@example.com',
  ) => {
    sqlite.prepare(
      `INSERT INTO provider_identities
       (project_id, user_id, provider, provider_user_id, email, email_verified, linked_at)
       VALUES ('calisthenics_care', ?, ?, ?, ?, 1, '2026-02-01 00:00:00')`
    ).run(userId, provider, providerUserId, email);
  };

  const insertSession = (id: string, userId: string, deviceName: string | null, revoked = false) => {
    sqlite.prepare(
      `INSERT INTO refresh_tokens
       (id, project_id, user_id, token_hash, device_name, user_agent, ip_address, expires_at, revoked, created_at, last_used_at)
       VALUES (?, 'calisthenics_care', ?, ?, ?, 'fixture-agent', '127.0.0.1', ?, ?, '2026-01-01 00:00:00', '2026-01-02 00:00:00')`
    ).run(id, userId, `${id}-hash`, deviceName, new Date(Date.now() + 86400000).toISOString(), revoked ? 1 : 0);
  };

  beforeEach(() => {
    sqlite = new DatabaseSync(':memory:');
    for (const file of readdirSync('migrations').filter(name => name.endsWith('.sql')).sort()) {
      sqlite.exec(readFileSync(join('migrations', file), 'utf8'));
    }
    sqlite.exec(USER_TABLE_DDL);
    sqlite.exec(
      `INSERT INTO projects (id, name, jwt_secret, user_table_name, site_url)
       VALUES ('calisthenics_care', 'Calisthenics Care', 'fixture-jwt', '${USER_TABLE}', 'https://health.sharpthought.app')`
    );
    env = {
      DB: d1(sqlite),
      EMAIL_CONFIRMATION_BASE_URL: 'https://health.sharpthought.app',
    } as unknown as Env;
    vi.spyOn(projectService, 'getProject').mockResolvedValue(project);
    vi.spyOn(emailService, 'sendProjectTemplate').mockResolvedValue(undefined);
    vi.spyOn(emailService, 'sendConfirmationEmail').mockResolvedValue(undefined);
  });
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); sqlite.close(); });

  describe('summary', () => {
    it('lists the ways in and the devices, and marks the one the request came from', async () => {
      const user = insertUser();
      insertIdentity(user.id, 'google', 'google-sub-1');
      insertSession('session-1', user.id, 'Member iPhone');
      insertSession('session-2', user.id, 'Member iPad');
      insertSession('session-old', user.id, 'Old phone', true);

      const summary = await service.summary(env, project, user, 'Member iPhone');

      expect(summary.waysIn).toEqual([
        { type: 'password', connected: false },
        { type: 'google', connected: true, detail: 'member@example.com' },
        { type: 'apple', connected: false },
      ]);
      expect(summary.devices.map(device => device.id)).toEqual(['session-1', 'session-2']);
      expect(summary.devices.map(device => device.current)).toEqual([true, false]);
      expect(summary.user.email).toBe('member@example.com');
    });

    it('lists the password and every provider of the account at once', async () => {
      const user = insertUser({ passwordHash: await hashPassword('StrongPass1') });
      insertIdentity(user.id, 'google', 'google-sub-1');
      insertIdentity(user.id, 'apple', 'apple-sub-1', 'relay@privaterelay.appleid.com');

      const summary = await service.summary(env, project, user);

      expect(summary.waysIn).toEqual([
        { type: 'password', connected: true },
        { type: 'google', connected: true, detail: 'member@example.com' },
        { type: 'apple', connected: true, detail: 'relay@privaterelay.appleid.com' },
      ]);
    });

    it('leaves the current device unmarked when the request names no device', async () => {
      const user = insertUser();
      insertSession('session-1', user.id, 'Member iPhone');

      const summary = await service.summary(env, project, user);

      expect(summary.devices[0].current).toBe(false);
    });
  });

  describe('setPassword', () => {
    it('sets a first password on an account that has none', async () => {
      const user = insertUser();

      const result = await service.setPassword(env, project, user, { newPassword: 'StrongPass1' });

      expect(result.user.passwordHash).toBeTruthy();
      expect(await (await import('../../src/utils/crypto')).verifyPassword('StrongPass1', result.user.passwordHash!)).toBe(true);
    });

    it('asks for the current password when the account has one', async () => {
      const user = insertUser({ passwordHash: await hashPassword('OldPass1') });

      await expect(service.setPassword(env, project, user, { newPassword: 'NewPass1' }))
        .rejects.toThrow('Your current password is required to change it');
      await expect(service.setPassword(env, project, user, { currentPassword: 'WrongPass1', newPassword: 'NewPass1' }))
        .rejects.toThrow('Your current password is not correct');
    });

    it('ends the other sessions and leaves the one it came from signed in', async () => {
      const user = insertUser();
      insertSession('session-1', user.id, 'Member iPhone');
      insertSession('session-2', user.id, 'Member iPad');
      const keepToken = 'keep-me';
      sqlite.prepare(
        `UPDATE refresh_tokens SET token_hash = ? WHERE id = 'session-1'`
      ).run(await hashToken(keepToken));

      const ending = await authService.endOtherSessions(env, project.id, user.id, keepToken);

      expect(ending.ended).toBe(1);
      expect(ending.signedInBefore).toBe(2);
      expect(ending.signedInAfter).toBe(1);
      const rows = sqlite.prepare(`SELECT id, revoked FROM refresh_tokens ORDER BY id`).all() as any[];
      expect(rows.find(row => row.id === 'session-1').revoked).toBe(0);
      expect(rows.find(row => row.id === 'session-2').revoked).toBe(1);
    });
  });

  describe('requestEmailChange', () => {
    it('sends the link to the new address and tells the old one', async () => {
      const user = insertUser();

      const result = await service.requestEmailChange(env, project, user, 'New@Example.com');

      expect(result.pendingEmail).toBe('new@example.com');
      const sent = vi.mocked(emailService.sendProjectTemplate).mock.calls;
      expect(sent[0][1]).toBe('new@example.com');
      expect(sent[0][3]).toBe('email_change');
      expect(sent[1][1]).toBe('member@example.com');
      expect(sent[1][3]).toBe('email_changed');
      const token = sqlite.prepare(`SELECT token_hash, payload FROM one_time_tokens WHERE token_type = 'email_change'`).get() as any;
      expect(JSON.parse(token.payload).previousEmail).toBe('member@example.com');
    });

    it('refuses the address already in use and one another account holds', async () => {
      const user = insertUser();
      await expect(service.requestEmailChange(env, project, user, 'member@example.com'))
        .rejects.toThrow('That is the address you already use');
      insertUser({ id: 'user-2', email: 'taken@example.com' });
      await expect(service.requestEmailChange(env, project, user, 'taken@example.com'))
        .rejects.toThrow('That address is already used by another account');
    });
  });

  describe('confirmEmailChange', () => {
    it('changes the sign-in name and keeps the rest of the account', async () => {
      const user = insertUser();
      insertIdentity(user.id, 'google', 'google-sub-1');
      const { pendingEmail } = await service.requestEmailChange(env, project, user, 'new@example.com');
      const token = (await vi.mocked(emailService.sendProjectTemplate).mock.calls[0][4]).action_url!.split('token=')[1];

      const result = await service.confirmEmailChange(env, project.id, token);

      expect(result.email).toBe(pendingEmail);
      const row = sqlite.prepare(`SELECT email, email_verified, display_name FROM ${USER_TABLE} WHERE id = ?`).get(user.id) as any;
      expect(row.email).toBe('new@example.com');
      expect(row.email_verified).toBe(1);
      expect(row.display_name).toBe('Member');
      // The way in survives the change of the address.
      const identity = sqlite.prepare(`SELECT provider FROM provider_identities WHERE user_id = ?`).get(user.id) as any;
      expect(identity.provider).toBe('google');
    });

    it('refuses a link that was already used', async () => {
      const user = insertUser();
      await service.requestEmailChange(env, project, user, 'new@example.com');
      const token = (await vi.mocked(emailService.sendProjectTemplate).mock.calls[0][4]).action_url!.split('token=')[1];

      await service.confirmEmailChange(env, project.id, token);

      await expect(service.confirmEmailChange(env, project.id, token))
        .rejects.toThrow('This link has already been used');
    });

    it('refuses a link that was never sent', async () => {
      await expect(service.confirmEmailChange(env, project.id, 'not-a-token'))
        .rejects.toThrow('This link is not valid');
    });
  });

  describe('disconnectProvider', () => {
    it('refuses when the account would be left with no way in', async () => {
      const user = insertUser({ passwordHash: null });
      insertIdentity(user.id, 'google', 'google-sub-1');

      await expect(service.disconnectProvider(env, project, user, 'google'))
        .rejects.toThrow('Set a password before you disconnect this');
    });

    it('removes the identity when the account has a password', async () => {
      const user = insertUser({ passwordHash: await hashPassword('StrongPass1') });
      insertIdentity(user.id, 'google', 'google-sub-1');

      await service.disconnectProvider(env, project, user, 'google');

      const rows = sqlite.prepare(`SELECT provider FROM provider_identities`).all() as any[];
      expect(rows).toHaveLength(0);
    });

    it('removes the identity when another provider is left', async () => {
      const user = insertUser({ passwordHash: null });
      insertIdentity(user.id, 'google', 'google-sub-1');
      insertIdentity(user.id, 'apple', 'apple-sub-1');

      await service.disconnectProvider(env, project, user, 'google');

      const rows = sqlite.prepare(`SELECT provider FROM provider_identities`).all() as any[];
      expect(rows.map(row => row.provider)).toEqual(['apple']);
    });

    it('refuses a way in that is not connected', async () => {
      const user = insertUser({ passwordHash: await hashPassword('StrongPass1') });
      insertIdentity(user.id, 'google', 'google-sub-1');

      await expect(service.disconnectProvider(env, project, user, 'apple'))
        .rejects.toThrow('apple is not connected to this account');
    });
  });

  describe('deleteAccount', () => {
    it('ends every session and leaves only the record that the account existed', async () => {
      const user = insertUser({ passwordHash: await hashPassword('StrongPass1') });
      insertIdentity(user.id, 'google', 'google-sub-1');
      insertSession('session-1', user.id, 'Member iPhone');

      await service.deleteAccount(env, project, user, { password: 'StrongPass1' });

      const row = sqlite.prepare(`SELECT email, display_name, password_hash, oauth_provider, status FROM ${USER_TABLE} WHERE id = ?`).get(user.id) as any;
      expect(row.email).toBe(`deleted-${user.id}@deleted.invalid`);
      expect(row.display_name).toBeNull();
      expect(row.password_hash).toBeNull();
      expect(row.oauth_provider).toBeNull();
      expect(row.status).toBe('deleted');
      const sessions = sqlite.prepare(`SELECT revoked FROM refresh_tokens`).all() as any[];
      expect(sessions[0].revoked).toBe(1);
    });

    it('removes every way in of the account', async () => {
      const user = insertUser({ passwordHash: await hashPassword('StrongPass1') });
      insertIdentity(user.id, 'google', 'google-sub-1');
      insertIdentity(user.id, 'apple', 'apple-sub-1');

      await service.deleteAccount(env, project, user, { password: 'StrongPass1' });

      const identities = sqlite.prepare(`SELECT provider FROM provider_identities`).all() as any[];
      expect(identities).toHaveLength(0);
    });

    it('takes the account\'s one-time tokens with it, so the address does not stay behind', async () => {
      const user = insertUser({ passwordHash: await hashPassword('StrongPass1') });
      const now = Math.floor(Date.now() / 1000);
      // A confirmation link and a reset link that were sent before the account was deleted.
      sqlite.prepare(
        `INSERT INTO one_time_tokens (id, project_id, user_id, email, token_hash, token_type, expires_at, created_at)
         VALUES ('token-confirm', 'calisthenics_care', ?, 'member@example.com', 'hash-confirm', 'confirmation', ?, ?)`
      ).run(user.id, now + 3600, now);
      sqlite.prepare(
        `INSERT INTO one_time_tokens (id, project_id, user_id, email, token_hash, token_type, expires_at, created_at)
         VALUES ('token-recovery', 'calisthenics_care', ?, 'member@example.com', 'hash-recovery', 'recovery', ?, ?)`
      ).run(user.id, now + 3600, now);

      await service.deleteAccount(env, project, user, { password: 'StrongPass1' });

      const tokens = sqlite.prepare(`SELECT id FROM one_time_tokens`).all() as any[];
      expect(tokens).toHaveLength(0);
    });

    it('leaves another member\'s link alone', async () => {
      const user = insertUser({ passwordHash: await hashPassword('StrongPass1') });
      const now = Math.floor(Date.now() / 1000);
      sqlite.prepare(
        `INSERT INTO one_time_tokens (id, project_id, user_id, email, token_hash, token_type, expires_at, created_at)
         VALUES ('token-other', 'calisthenics_care', 'other-user', 'other@example.com', 'hash-other', 'recovery', ?, ?)`
      ).run(now + 3600, now);

      await service.deleteAccount(env, project, user, { password: 'StrongPass1' });

      const tokens = sqlite.prepare(`SELECT id FROM one_time_tokens`).all() as any[];
      expect(tokens.map(token => token.id)).toEqual(['token-other']);
    });

    it('asks for the password when the account has one', async () => {
      const user = insertUser({ passwordHash: await hashPassword('StrongPass1') });

      await expect(service.deleteAccount(env, project, user, {}))
        .rejects.toThrow('Your password is required to delete the account');
      await expect(service.deleteAccount(env, project, user, { password: 'WrongPass1' }))
        .rejects.toThrow('Your password is not correct');
    });

    it('deletes an account that only has a provider identity', async () => {
      const user = insertUser({ passwordHash: null });

      await service.deleteAccount(env, project, user, {});

      const row = sqlite.prepare(`SELECT status FROM ${USER_TABLE} WHERE id = ?`).get(user.id) as any;
      expect(row.status).toBe('deleted');
    });
  });

  describe('the grant at Apple', () => {
    /** The environment with the Apple credential, so the service may talk to Apple. */
    const appleEnv = () => ({
      ...env,
      APPLE_CLIENT_ID: 'app.sharpthought.health',
      APPLE_TEAM_ID: 'TEAM123456',
      APPLE_KEY_ID: 'KEY1234567',
      APPLE_PRIVATE_KEY: p8,
      ENCRYPTION_KEY: 'a-synthetic-encryption-key-for-tests',
    }) as unknown as Env;

    const auditEvents = () =>
      sqlite.prepare(
        `SELECT event_type, event_data FROM audit_logs WHERE event_type LIKE 'apple_grant%' ORDER BY created_at`,
      ).all() as any[];

    it('carries the grant of the account in the summary', async () => {
      const user = insertUser();
      expect((await service.summary(env, project, user)).appleGrant)
        .toEqual({ status: 'none', endedAt: null });

      // An Apple way in is connected, but the service holds no grant it could end.
      insertIdentity(user.id, 'apple', 'apple-sub-1');
      expect((await service.summary(env, project, user)).appleGrant)
        .toEqual({ status: 'not_configured', endedAt: null });

      await recordGrant(appleEnv(), project.id, user.id, 'apple-sub-1', 'the-refresh-token', 'open', null);
      expect((await service.summary(env, project, user)).appleGrant)
        .toEqual({ status: 'open', endedAt: null });
    });

    it('ends the grant at Apple when Apple allows, and takes the way in off', async () => {
      const user = insertUser({ passwordHash: await hashPassword('StrongPass1') });
      insertIdentity(user.id, 'apple', 'apple-sub-1');
      await recordGrant(appleEnv(), project.id, user.id, 'apple-sub-1', 'the-refresh-token', 'open', null);
      vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 200 })));

      const result = await service.disconnectProvider(appleEnv(), project, user, 'apple');

      expect(result.appleGrant.status).toBe('ended');
      expect(result.appleGrant.endedAt).toBeTruthy();
      const identities = sqlite.prepare(`SELECT provider FROM provider_identities`).all() as any[];
      expect(identities).toHaveLength(0);
    });

    it('says the truth when Apple does not allow, and still takes the way in off', async () => {
      const user = insertUser({ passwordHash: await hashPassword('StrongPass1') });
      insertIdentity(user.id, 'apple', 'apple-sub-1');
      await recordGrant(appleEnv(), project.id, user.id, 'apple-sub-1', 'the-refresh-token', 'open', null);
      vi.stubGlobal('fetch', vi.fn(async () => new Response('invalid_request', { status: 400 })));

      const result = await service.disconnectProvider(appleEnv(), project, user, 'apple');

      expect(result.appleGrant.status).toBe('open');
      expect(result.appleGrant.endedAt).toBeNull();
      const identities = sqlite.prepare(`SELECT provider FROM provider_identities`).all() as any[];
      expect(identities).toHaveLength(0);
    });

    it('takes a Google way in off without touching the grant at Apple', async () => {
      const user = insertUser({ passwordHash: await hashPassword('StrongPass1') });
      insertIdentity(user.id, 'google', 'google-sub-1');
      insertIdentity(user.id, 'apple', 'apple-sub-1');
      await recordGrant(appleEnv(), project.id, user.id, 'apple-sub-1', 'the-refresh-token', 'open', null);
      const fetchMock = vi.fn(async () => new Response(null, { status: 200 }));
      vi.stubGlobal('fetch', fetchMock);

      const result = await service.disconnectProvider(appleEnv(), project, user, 'google');

      expect(result.appleGrant).toEqual({ status: 'open', endedAt: null });
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('ends the grant at Apple when the account goes, and writes it down', async () => {
      const user = insertUser({ passwordHash: await hashPassword('StrongPass1') });
      insertIdentity(user.id, 'apple', 'apple-sub-1');
      await recordGrant(appleEnv(), project.id, user.id, 'apple-sub-1', 'the-refresh-token', 'open', null);
      vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 200 })));

      await service.deleteAccount(appleEnv(), project, user, { password: 'StrongPass1' });

      const events = auditEvents();
      expect(events.map(event => event.event_type)).toEqual(['apple_grant_ended']);
      expect(JSON.stringify(events)).not.toContain('the-refresh-token');
    });

    it('writes down that the grant at Apple did not end', async () => {
      const user = insertUser({ passwordHash: await hashPassword('StrongPass1') });
      insertIdentity(user.id, 'apple', 'apple-sub-1');
      await recordGrant(appleEnv(), project.id, user.id, 'apple-sub-1', 'the-refresh-token', 'open', null);
      vi.stubGlobal('fetch', vi.fn(async () => new Response('invalid_request', { status: 400 })));

      await service.deleteAccount(appleEnv(), project, user, { password: 'StrongPass1' });

      const events = auditEvents();
      expect(events.map(event => event.event_type)).toEqual(['apple_grant_not_ended']);
      expect(JSON.parse(events[0].event_data).reason).toBeTruthy();
      expect(JSON.stringify(events)).not.toContain('the-refresh-token');
    });

    it('says the grant did not end when no credential is configured', async () => {
      const user = insertUser({ passwordHash: await hashPassword('StrongPass1') });
      insertIdentity(user.id, 'apple', 'apple-sub-1');
      await recordGrant(appleEnv(), project.id, user.id, 'apple-sub-1', 'the-refresh-token', 'open', null);

      await service.deleteAccount(env, project, user, { password: 'StrongPass1' });

      const events = auditEvents();
      expect(events.map(event => event.event_type)).toEqual(['apple_grant_not_ended']);
      expect(JSON.parse(events[0].event_data).reason).toMatch(/not configured/);
    });
  });
});
