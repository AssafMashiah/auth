import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import app from '../../src/index';
import { jwtService } from '../../src/services/jwt-service';
import { emailService } from '../../src/services/email-service';
import { auditService } from '../../src/services/audit-service';
import { recordGrant } from '../../src/services/apple-grant-service';
import { hashPassword } from '../../src/utils/crypto';
import type { Env, Project } from '../../src/types';

/**
 * The account routes, over the real service and a real SQLite database built from the migrations.
 * Only the email is mocked.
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
const APPLE_BUNDLE = 'app.sharpthought.health';

/** Apple's keys, faked: the identity token is signed with a local key pair. */
const b64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const enc = (obj: object) => b64url(new TextEncoder().encode(JSON.stringify(obj)));

let appleKeys: CryptoKeyPair;
let appleJwk: JsonWebKey & { kid: string };
/** A .p8 key made for this test run; no credential is kept in the repository. */
let p8 = '';

beforeAll(async () => {
  appleKeys = (await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true,
    ['sign', 'verify'],
  )) as CryptoKeyPair;
  appleJwk = { ...(await crypto.subtle.exportKey('jwk', appleKeys.publicKey)), kid: 'test-key' } as any;

  const pair = (await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify'],
  )) as CryptoKeyPair;
  const pkcs8 = new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey));
  const body = btoa(String.fromCharCode(...pkcs8));
  p8 = `-----BEGIN PRIVATE KEY-----\n${body.match(/.{1,64}/g)!.join('\n')}\n-----END PRIVATE KEY-----\n`;
});

const sha256Hex = async (value: string) => {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest)).map(byte => byte.toString(16).padStart(2, '0')).join('');
};

const signAppleToken = async (payload: Record<string, unknown>) => {
  const head = enc({ alg: 'RS256', kid: 'test-key' });
  const body = enc(payload);
  const signature = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    appleKeys.privateKey,
    new TextEncoder().encode(`${head}.${body}`),
  );
  return `${head}.${body}.${b64url(new Uint8Array(signature))}`;
};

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

describe('Account routes', () => {
  let sqlite: DatabaseSync;
  let env: Env;
  let token: string;

  const request = (method: string, path: string, body?: any, auth = true) => {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (auth && token) headers.Authorization = `Bearer ${token}`;
    return app.fetch(
      new Request(`http://localhost${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
      env
    );
  };

  const insertUser = (overrides: Record<string, any> = {}) => {
    sqlite.prepare(
      `INSERT INTO ${USER_TABLE}
       (id, email, email_verified, password_hash, display_name, status)
       VALUES ('user-1', 'member@example.com', 1, NULL, 'Member', 'active')`
    ).run();
    for (const [column, value] of Object.entries(overrides)) {
      sqlite.prepare(`UPDATE ${USER_TABLE} SET ${column} = ? WHERE id = 'user-1'`).run(value);
    }
  };

  /** A way in that is not a password, held in the shared provider_identities table. */
  const insertIdentity = (
    provider: string,
    providerUserId: string,
    email = 'member@example.com',
  ) => {
    sqlite.prepare(
      `INSERT INTO provider_identities
       (project_id, user_id, provider, provider_user_id, email, email_verified, linked_at)
       VALUES ('calisthenics_care', 'user-1', ?, ?, ?, 1, '2026-02-01 00:00:00')`
    ).run(provider, providerUserId, email);
  };

  beforeEach(async () => {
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
      APPLE_AUDIENCES: JSON.stringify({ calisthenics_care: [APPLE_BUNDLE] }),
      APPLE_CLIENT_ID: APPLE_BUNDLE,
      APPLE_TEAM_ID: 'TEAM123456',
      APPLE_KEY_ID: 'KEY1234567',
      APPLE_PRIVATE_KEY: p8,
      ENCRYPTION_KEY: 'a-synthetic-encryption-key-for-tests',
    } as unknown as Env;
    vi.spyOn(emailService, 'sendProjectTemplate').mockResolvedValue(undefined);
    vi.spyOn(emailService, 'sendConfirmationEmail').mockResolvedValue(undefined);
  });
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); sqlite.close(); });

  it('refuses the account routes without an access token', async () => {
    const response = await request('GET', '/api/auth/calisthenics_care/account', undefined, false);
    expect(response.status).toBe(401);
  });

  it('answers the ways in and the devices', async () => {
    insertUser();
    insertIdentity('google', 'google-sub-1');
    token = await jwtService.generateAccessToken(project, 'user-1', 'member@example.com');

    const response = await request('GET', '/api/auth/calisthenics_care/account');
    const body = await response.json() as any;

    expect(response.status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.data.waysIn).toEqual([
      { type: 'password', connected: false },
      { type: 'google', connected: true, detail: 'member@example.com' },
      { type: 'apple', connected: false },
    ]);
    expect(body.data.devices).toEqual([]);
  });

  it('answers the password and every provider of the account at once', async () => {
    insertUser({ password_hash: await hashPassword('StrongPass1') });
    insertIdentity('google', 'google-sub-1');
    insertIdentity('apple', 'apple-sub-1', 'relay@privaterelay.appleid.com');
    token = await jwtService.generateAccessToken(project, 'user-1', 'member@example.com');

    const response = await request('GET', '/api/auth/calisthenics_care/account');
    const body = await response.json() as any;

    expect(response.status).toBe(200);
    expect(body.data.waysIn).toEqual([
      { type: 'password', connected: true },
      { type: 'google', connected: true, detail: 'member@example.com' },
      { type: 'apple', connected: true, detail: 'relay@privaterelay.appleid.com' },
    ]);
  });

  it('sets a first password', async () => {
    insertUser();
    token = await jwtService.generateAccessToken(project, 'user-1', 'member@example.com');

    const response = await request('POST', '/api/auth/calisthenics_care/account/password', {
      newPassword: 'StrongPass1',
    });

    expect(response.status).toBe(200);
    const row = sqlite.prepare(`SELECT password_hash FROM ${USER_TABLE}`).get() as any;
    expect(row.password_hash).toBeTruthy();
  });

  it('refuses a password that breaks the rules', async () => {
    insertUser();
    token = await jwtService.generateAccessToken(project, 'user-1', 'member@example.com');

    const response = await request('POST', '/api/auth/calisthenics_care/account/password', {
      newPassword: 'short',
    });

    expect(response.status).toBe(400);
  });

  it('refuses to disconnect the only way in', async () => {
    insertUser();
    insertIdentity('google', 'google-sub-1');
    token = await jwtService.generateAccessToken(project, 'user-1', 'member@example.com');

    const response = await request('POST', '/api/auth/calisthenics_care/account/provider/disconnect', {
      provider: 'google',
    });
    const body = await response.json() as any;

    expect(response.status).toBe(400);
    expect(body.error).toContain('Set a password before you disconnect this');
  });

  it('disconnects a way in when the account has a password', async () => {
    insertUser({ password_hash: await hashPassword('StrongPass1') });
    insertIdentity('google', 'google-sub-1');
    token = await jwtService.generateAccessToken(project, 'user-1', 'member@example.com');

    const response = await request('POST', '/api/auth/calisthenics_care/account/provider/disconnect', {
      provider: 'google',
    });

    expect(response.status).toBe(200);
    const identities = sqlite.prepare(`SELECT provider FROM provider_identities`).all() as any[];
    expect(identities).toHaveLength(0);
  });

  it('disconnects a way in when another one is left', async () => {
    insertUser();
    insertIdentity('google', 'google-sub-1');
    insertIdentity('apple', 'apple-sub-1');
    token = await jwtService.generateAccessToken(project, 'user-1', 'member@example.com');

    const response = await request('POST', '/api/auth/calisthenics_care/account/provider/disconnect', {
      provider: 'google',
    });

    expect(response.status).toBe(200);
    const identities = sqlite.prepare(`SELECT provider FROM provider_identities`).all() as any[];
    expect(identities.map(row => row.provider)).toEqual(['apple']);
  });

  it('answers the grant at Apple when Apple is disconnected', async () => {
    insertUser({ password_hash: await hashPassword('StrongPass1') });
    insertIdentity('apple', 'apple-sub-1');
    await recordGrant(env, 'calisthenics_care', 'user-1', 'apple-sub-1', 'the-refresh-token', 'open', null);
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 200 })));
    token = await jwtService.generateAccessToken(project, 'user-1', 'member@example.com');

    const response = await request('POST', '/api/auth/calisthenics_care/account/provider/disconnect', {
      provider: 'apple',
    });
    const body = await response.json() as any;

    expect(response.status).toBe(200);
    expect(body.data.appleGrant.status).toBe('ended');
    expect(body.data.appleGrant.endedAt).toBeTruthy();
    expect(body.message).toBe(
      'Apple is no longer connected to this account, and the grant at Apple has ended.',
    );
    const identities = sqlite.prepare(`SELECT provider FROM provider_identities`).all() as any[];
    expect(identities).toHaveLength(0);
  });

  it('tells the truth when the grant at Apple did not end', async () => {
    insertUser({ password_hash: await hashPassword('StrongPass1') });
    insertIdentity('apple', 'apple-sub-1');
    await recordGrant(env, 'calisthenics_care', 'user-1', 'apple-sub-1', 'the-refresh-token', 'open', null);
    vi.stubGlobal('fetch', vi.fn(async () => new Response('invalid_request', { status: 400 })));
    token = await jwtService.generateAccessToken(project, 'user-1', 'member@example.com');

    const response = await request('POST', '/api/auth/calisthenics_care/account/provider/disconnect', {
      provider: 'apple',
    });
    const body = await response.json() as any;

    expect(response.status).toBe(200);
    expect(body.data.appleGrant.status).toBe('open');
    expect(body.data.appleGrant.endedAt).toBeNull();
    expect(body.message).toBe(
      'Apple is no longer connected to this account. The grant at Apple ends when you remove the app in your Apple account settings.',
    );
    // The way in comes off either way.
    const identities = sqlite.prepare(`SELECT provider FROM provider_identities`).all() as any[];
    expect(identities).toHaveLength(0);
  });

  it('carries the grant at Apple in the account summary', async () => {
    insertUser();
    token = await jwtService.generateAccessToken(project, 'user-1', 'member@example.com');

    const response = await request('GET', '/api/auth/calisthenics_care/account');
    const body = await response.json() as any;

    expect(response.status).toBe(200);
    expect(body.data.appleGrant).toEqual({ status: 'none', endedAt: null });
  });

  it('keeps account responses private and exposes the same cutoff to the app backend', async () => {
    insertUser();
    token = await jwtService.generateAccessToken(project, 'user-1', 'member@example.com');
    const claims = await jwtService.verifyAccessToken(token, project.jwtSecret, project.jwtAlgorithm);
    const read = () => request('GET', '/api/auth/calisthenics_care/account');
    expect((await read()).headers.get('cache-control')).toContain('no-store');
    const { CareSessions } = await import('../../src/index');
    const service = new CareSessions({} as any, env);
    expect(await service.accepts(claims.sub, claims.iat)).toBe(true);
    expect((await request('POST', '/api/auth/calisthenics_care/account/sessions/end-all')).status).toBe(200);
    expect(await service.accepts(claims.sub, claims.iat)).toBe(false);
    expect(await service.accepts('another-user', claims.iat)).toBe(true);
    for (let i = 0; i < 3; i++) expect((await read()).status).toBe(401);
  });

  it('ends every session', async () => {
    insertUser();
    token = await jwtService.generateAccessToken(project, 'user-1', 'member@example.com');
    sqlite.prepare(
      `INSERT INTO refresh_tokens (id, project_id, user_id, token_hash, expires_at, revoked)
       VALUES ('session-1', 'calisthenics_care', 'user-1', 'hash-1', ?, 0)`
    ).run(new Date(Date.now() + 86400000).toISOString());

    const response = await request('POST', '/api/auth/calisthenics_care/account/sessions/end-all');

    expect(response.status).toBe(200);
    const row = sqlite.prepare(`SELECT revoked FROM refresh_tokens WHERE id = 'session-1'`).get() as any;
    expect(row.revoked).toBe(1);
    expect((await request('GET', '/api/auth/calisthenics_care/account')).status).toBe(401);
    expect((await request('GET', '/api/auth/calisthenics_care/me')).status).toBe(401);
  });

  it('rejects an old bearer without a refresh row and accepts a later sign-in for the same member', async () => {
    insertUser();
    const previous = await jwtService.generateAccessToken(project, 'user-1', 'member@example.com');
    token = previous;
    expect((await request('POST', '/api/auth/calisthenics_care/account/sessions/end-all')).status).toBe(200);
    expect((await request('GET', '/api/auth/calisthenics_care/account')).status).toBe(401);
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(Date.now() + 3000);
      token = await jwtService.generateAccessToken(project, 'user-1', 'member@example.com');
      expect((await request('GET', '/api/auth/calisthenics_care/account')).status).toBe(200);
      token = previous;
      expect((await request('GET', '/api/auth/calisthenics_care/account')).status).toBe(401);
    } finally { vi.useRealTimers(); }
  });

  it('ends every session even when the row of the sign-out cannot be written', async () => {
    insertUser();
    token = await jwtService.generateAccessToken(project, 'user-1', 'member@example.com');
    sqlite.prepare(
      `INSERT INTO refresh_tokens (id, project_id, user_id, token_hash, expires_at, revoked)
       VALUES ('session-1', 'calisthenics_care', 'user-1', 'hash-1', ?, 0)`
    ).run(new Date(Date.now() + 86400000).toISOString());
    const original = auditService.logEvent.bind(auditService);
    vi.spyOn(auditService, 'logEvent').mockImplementation(async (env: any, data: any) => {
      if (data.eventType === 'user_logout') throw new Error('the audit table is down');
      return original(env, data);
    });
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});

    const response = await request('POST', '/api/auth/calisthenics_care/account/sessions/end-all');

    // The sessions are ended, and the answer says so: a row that cannot be written does not turn a
    // sign-out that happened into an error.
    expect(response.status).toBe(200);
    const row = sqlite.prepare(`SELECT revoked FROM refresh_tokens WHERE id = 'session-1'`).get() as any;
    expect(row.revoked).toBe(1);
    expect(logged).toHaveBeenCalled();
  });

  it('asks for a new address and applies it when the link is used', async () => {
    insertUser();
    token = await jwtService.generateAccessToken(project, 'user-1', 'member@example.com');

    const asked = await request('POST', '/api/auth/calisthenics_care/account/email', {
      newEmail: 'new@example.com',
    });
    expect(asked.status).toBe(200);

    const link = (vi.mocked(emailService.sendProjectTemplate).mock.calls[0][4]).action_url!;
    const confirmed = await request('GET', `/api/auth/calisthenics_care/account/email/confirm?token=${link.split('token=')[1]}`, undefined, false);

    expect(confirmed.status).toBe(200);
    const row = sqlite.prepare(`SELECT email FROM ${USER_TABLE}`).get() as any;
    expect(row.email).toBe('new@example.com');
  });

  it('deletes the account', async () => {
    insertUser({ password_hash: await hashPassword('StrongPass1') });
    insertIdentity('google', 'google-sub-1');
    token = await jwtService.generateAccessToken(project, 'user-1', 'member@example.com');

    const response = await request('DELETE', '/api/auth/calisthenics_care/account', { password: 'StrongPass1' });

    expect(response.status).toBe(200);
    const row = sqlite.prepare(`SELECT status, email FROM ${USER_TABLE}`).get() as any;
    expect(row.status).toBe('deleted');
    expect(row.email).toBe('deleted-user-1@deleted.invalid');
    const identities = sqlite.prepare(`SELECT provider FROM provider_identities`).all() as any[];
    expect(identities).toHaveLength(0);
  });

  it('deletes the account even when the row of the deletion cannot be written', async () => {
    insertUser({ password_hash: await hashPassword('StrongPass1') });
    insertIdentity('google', 'google-sub-1');
    token = await jwtService.generateAccessToken(project, 'user-1', 'member@example.com');
    const original = auditService.logEvent.bind(auditService);
    vi.spyOn(auditService, 'logEvent').mockImplementation(async (env: any, data: any) => {
      if (data.eventType === 'user_deleted') throw new Error('the audit table is down');
      return original(env, data);
    });
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});

    const response = await request('DELETE', '/api/auth/calisthenics_care/account', { password: 'StrongPass1' });

    // The account is gone, and the answer says so.
    expect(response.status).toBe(200);
    const row = sqlite.prepare(`SELECT status FROM ${USER_TABLE}`).get() as any;
    expect(row.status).toBe('deleted');
    expect(logged).toHaveBeenCalled();
  });

  it('leaves no address behind in the rows nobody wrote under the account', async () => {
    insertUser({ password_hash: await hashPassword('StrongPass1') });
    // The service wrote the address down without saying whose it was.
    sqlite.prepare(
      `INSERT INTO audit_logs (id, project_id, event_type, event_status, user_id, event_data, created_at)
       VALUES ('audit-unattributed', 'calisthenics_care', 'password_reset_requested', 'failure', NULL, '{"email":"member@example.com","error":"the mail layer refused"}', '2026-01-01 00:00:00')`
    ).run();
    token = await jwtService.generateAccessToken(project, 'user-1', 'member@example.com');

    const response = await request('DELETE', '/api/auth/calisthenics_care/account', { password: 'StrongPass1' });

    expect(response.status).toBe(200);
    const row = sqlite
      .prepare(`SELECT event_data FROM audit_logs WHERE id = 'audit-unattributed'`)
      .get() as any;
    expect(row.event_data).not.toContain('member@example.com');
  });

  it('answers accountCreated when the Apple sign-in opens an account', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ keys: [appleJwk as any] })));
    const rawNonce = 'a-fresh-nonce-value-0001';
    const identityToken = await signAppleToken({
      iss: 'https://appleid.apple.com',
      aud: APPLE_BUNDLE,
      sub: 'apple-sub-1',
      email: 'member@example.com',
      email_verified: 'true',
      nonce: await sha256Hex(rawNonce),
      exp: Math.floor(Date.now() / 1000) + 600,
    });

    const response = await request('POST', '/api/auth/calisthenics_care/apple', {
      identityToken,
      nonce: rawNonce,
    }, false);

    expect(response.status).toBe(200);
    const body = await response.json() as any;
    expect(body.success).toBe(true);
    expect(body.data.accountCreated).toBe(true);
    expect(body.data.accessToken).toBeTruthy();
    expect(body.data.refreshToken).toBeTruthy();

    const identities = sqlite.prepare(`SELECT provider, provider_user_id FROM provider_identities`).all() as any[];
    expect(identities).toEqual([{ provider: 'apple', provider_user_id: 'apple-sub-1' }]);
  });

  it('refuses an Apple sign-in whose nonce does not match the token', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ keys: [appleJwk as any] })));
    const identityToken = await signAppleToken({
      iss: 'https://appleid.apple.com',
      aud: APPLE_BUNDLE,
      sub: 'apple-sub-1',
      email: 'member@example.com',
      email_verified: 'true',
      nonce: await sha256Hex('another-nonce-value-0002'),
      exp: Math.floor(Date.now() / 1000) + 600,
    });

    const response = await request('POST', '/api/auth/calisthenics_care/apple', {
      identityToken,
      nonce: 'a-fresh-nonce-value-0001',
    }, false);

    expect(response.status).toBe(401);
    const body = await response.json() as any;
    expect(body.error).toContain('nonce');
  });

  it('joins the Apple identity to an account that already has a Google one', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ keys: [appleJwk as any] })));
    insertUser();
    insertIdentity('google', 'google-sub-1');
    const rawNonce = 'a-fresh-nonce-value-0004';
    const identityToken = await signAppleToken({
      iss: 'https://appleid.apple.com',
      aud: APPLE_BUNDLE,
      sub: 'apple-sub-1',
      email: 'member@example.com',
      email_verified: 'true',
      nonce: await sha256Hex(rawNonce),
      exp: Math.floor(Date.now() / 1000) + 600,
    });

    const response = await request('POST', '/api/auth/calisthenics_care/apple', {
      identityToken,
      nonce: rawNonce,
    }, false);

    expect(response.status).toBe(200);
    const body = await response.json() as any;
    // The account already existed, so nothing new was opened.
    expect(body.data.accountCreated).toBe(false);
    expect(body.data.user.email).toBe('member@example.com');

    const identities = sqlite.prepare(`SELECT provider FROM provider_identities ORDER BY provider`).all() as any[];
    expect(identities.map(row => row.provider)).toEqual(['apple', 'google']);
  });

  it('refuses a replayed Apple identity token', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ keys: [appleJwk as any] })));
    const rawNonce = 'a-fresh-nonce-value-0003';
    const identityToken = await signAppleToken({
      iss: 'https://appleid.apple.com',
      aud: APPLE_BUNDLE,
      sub: 'apple-sub-1',
      email: 'member@example.com',
      email_verified: 'true',
      nonce: await sha256Hex(rawNonce),
      exp: Math.floor(Date.now() / 1000) + 600,
    });

    const first = await request('POST', '/api/auth/calisthenics_care/apple', {
      identityToken,
      nonce: rawNonce,
    }, false);
    expect(first.status).toBe(200);

    // The same token and the same nonce a second time: the nonce was already used.
    const replayed = await request('POST', '/api/auth/calisthenics_care/apple', {
      identityToken,
      nonce: rawNonce,
    }, false);

    expect(replayed.status).toBe(401);
    const body = await replayed.json() as any;
    expect(body.error).toContain('already been used');
  });
});
