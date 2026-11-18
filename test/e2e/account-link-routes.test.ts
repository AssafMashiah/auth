import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import app from '../../src/index';
import { jwtService } from '../../src/services/jwt-service';
import { hashPassword } from '../../src/utils/crypto';
import type { Env, Project } from '../../src/types';

/**
 * Connecting Apple or Google to the account that is signed in, over the real service and a real
 * SQLite database built from the migrations. Apple and Google are answered by stubbed fetches;
 * every key is made for this test run.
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
const USER_TABLE = 'calisthenics_care_users';
const APPLE_BUNDLE = 'app.sharpthought.health';
const REDIRECT = 'app.sharpthought.health:/oauth/google';
const RELAY = 'abc123@privaterelay.appleid.com';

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

let nonceCounter = 0;
/** A fresh raw nonce and an Apple identity token that carries its hash. */
const appleToken = async (over: Record<string, unknown> = {}) => {
  nonceCounter += 1;
  const nonce = `link-nonce-value-${String(nonceCounter).padStart(6, '0')}`;
  const identityToken = await signAppleToken({
    iss: 'https://appleid.apple.com',
    aud: APPLE_BUNDLE,
    sub: 'apple-sub-1',
    email: RELAY,
    email_verified: 'true',
    nonce: await sha256Hex(nonce),
    exp: Math.floor(Date.now() / 1000) + 600,
    ...over,
  });
  return { identityToken, nonce };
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
  id: PROJECT_ID,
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
  redirectUrls: [REDIRECT] as any,
  createdAt: '2026-01-01 00:00:00',
  updatedAt: '2026-01-01 00:00:00',
  createdBy: null,
};

describe('Connecting a way in to the signed-in account', () => {
  let sqlite: DatabaseSync;
  let env: Env;
  /** What Google's userinfo answers for the code exchange. */
  let googleUser: Record<string, unknown>;
  /** What Apple's token endpoint answers. */
  let appleTokenAnswer: () => Response;

  const tokenFor = (userId: string, email: string) => jwtService.generateAccessToken(project, userId, email);

  const call = async (
    method: string,
    path: string,
    options: { body?: any; token?: string; cookie?: string; ip?: string } = {},
  ) => {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (options.ip) headers['CF-Connecting-IP'] = options.ip;
    if (options.token) headers.Authorization = `Bearer ${options.token}`;
    if (options.cookie) headers.Cookie = options.cookie;
    const response = await app.fetch(
      new Request(`http://localhost/api/auth/${PROJECT_ID}${path}`, {
        method,
        headers,
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
      }),
      env,
    );
    return { status: response.status, body: await response.json() as any, headers: response.headers };
  };

  const insertUser = (id: string, email: string, columns: Record<string, any> = {}) => {
    sqlite.prepare(
      `INSERT INTO ${USER_TABLE} (id, email, email_verified, password_hash, display_name, status)
       VALUES (?, ?, 1, NULL, 'Member', 'active')`
    ).run(id, email);
    for (const [column, value] of Object.entries(columns)) {
      sqlite.prepare(`UPDATE ${USER_TABLE} SET ${column} = ? WHERE id = ?`).run(value, id);
    }
  };

  const insertIdentity = (userId: string, provider: string, providerUserId: string, email = 'member@example.com') => {
    sqlite.prepare(
      `INSERT INTO provider_identities
       (project_id, user_id, provider, provider_user_id, email, email_verified, linked_at)
       VALUES (?, ?, ?, ?, ?, 1, '2026-02-01 00:00:00')`
    ).run(PROJECT_ID, userId, provider, providerUserId, email);
  };

  const identities = () => sqlite.prepare(
    `SELECT user_id, provider, provider_user_id, email FROM provider_identities ORDER BY user_id, provider`
  ).all() as any[];
  const sessions = () => sqlite.prepare(`SELECT id FROM refresh_tokens`).all() as any[];
  const accounts = () => sqlite.prepare(`SELECT id, email FROM ${USER_TABLE} ORDER BY id`).all() as any[];
  const linkEvents = () => sqlite.prepare(
    `SELECT user_id, event_data FROM audit_logs WHERE event_type = 'oauth_linked'`
  ).all() as any[];

  beforeEach(() => {
    sqlite = new DatabaseSync(':memory:');
    for (const file of readdirSync('migrations').filter(name => name.endsWith('.sql')).sort()) {
      sqlite.exec(readFileSync(join('migrations', file), 'utf8'));
    }
    sqlite.exec(USER_TABLE_DDL);
    sqlite.prepare(
      `INSERT INTO projects (id, name, jwt_secret, user_table_name, site_url, redirect_urls)
       VALUES (?, 'Calisthenics Care', 'fixture-jwt', ?, 'https://health.sharpthought.app', ?)`
    ).run(PROJECT_ID, USER_TABLE, JSON.stringify([REDIRECT]));
    sqlite.prepare(
      `INSERT INTO project_oauth_providers
       (project_id, provider_name, enabled, client_id, client_secret, authorization_url, token_url, user_info_url, scopes)
       VALUES (?, 'google', 1, 'google-client-id', 'synthetic-client-secret',
               'https://accounts.google.com/o/oauth2/v2/auth', 'https://oauth2.googleapis.com/token',
               'https://www.googleapis.com/oauth2/v2/userinfo', '["email","profile","openid"]')`
    ).run(PROJECT_ID);
    env = {
      DB: d1(sqlite),
      APPLE_AUDIENCES: JSON.stringify({ [PROJECT_ID]: [APPLE_BUNDLE] }),
      APPLE_CLIENT_ID: APPLE_BUNDLE,
      APPLE_TEAM_ID: 'TEAM123456',
      APPLE_KEY_ID: 'KEY1234567',
      APPLE_PRIVATE_KEY: p8,
      ENCRYPTION_KEY: 'a-synthetic-encryption-key-for-tests',
    } as unknown as Env;

    googleUser = { id: 'google-sub-1', email: 'Other.Address@gmail.com', verified_email: true, name: 'Member' };
    appleTokenAnswer = () => Response.json({ refresh_token: 'apple-refresh-token' });
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === 'https://appleid.apple.com/auth/keys') return Response.json({ keys: [appleJwk] });
      if (url === 'https://appleid.apple.com/auth/token') return appleTokenAnswer();
      if (url === 'https://oauth2.googleapis.com/token') return Response.json({ access_token: 'google-access' });
      if (url === 'https://www.googleapis.com/oauth2/v2/userinfo') return Response.json(googleUser);
      return new Response(null, { status: 404 });
    }));
    insertUser('user-1', 'member@example.com', { password_hash: null });
  });
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); sqlite.close(); });

  describe('POST /account/link/apple', () => {
    it('refuses without an access token', async () => {
      const response = await call('POST', '/account/link/apple', { body: await appleToken() });
      expect(response.status).toBe(401);
      expect(identities()).toEqual([]);
    });

    it('connects an Apple ID whose address differs, and answers the account summary', async () => {
      sqlite.prepare(`UPDATE ${USER_TABLE} SET password_hash = ? WHERE id = 'user-1'`).run(await hashPassword('StrongPass1'));
      const token = await tokenFor('user-1', 'member@example.com');

      const response = await call('POST', '/account/link/apple', { body: await appleToken(), token });

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(response.body.data.user).toMatchObject({ id: 'user-1', email: 'member@example.com' });
      expect(response.body.data.waysIn).toEqual([
        { type: 'password', connected: true },
        { type: 'google', connected: false },
        { type: 'apple', connected: true, detail: RELAY },
      ]);
      expect(response.body.data.devices).toEqual([]);
      expect(response.body.data).toHaveProperty('appleGrant');
      // No session, no new account, and the primary address stays.
      expect(response.body.data).not.toHaveProperty('accessToken');
      expect(sessions()).toEqual([]);
      expect(accounts()).toEqual([{ id: 'user-1', email: 'member@example.com' }]);
      expect(identities()).toEqual([
        { user_id: 'user-1', provider: 'apple', provider_user_id: 'apple-sub-1', email: RELAY },
      ]);
      const events = linkEvents();
      expect(events).toHaveLength(1);
      expect(events[0].user_id).toBe('user-1');
      expect(JSON.parse(events[0].event_data)).toMatchObject({ provider: 'apple' });
    });

    it('connects an Apple ID that shares no address at all', async () => {
      const token = await tokenFor('user-1', 'member@example.com');
      // An Apple ID that authorized the app before carries no address in later tokens.
      const response = await call('POST', '/account/link/apple', {
        body: await appleToken({ email: undefined, email_verified: undefined }),
        token,
      });

      expect(response.status).toBe(200);
      // The account's own address stands in when Apple shared none.
      expect(response.body.data.waysIn[2]).toEqual({ type: 'apple', connected: true, detail: 'member@example.com' });
    });

    it('answers 200 again when the Apple ID is already connected to this account', async () => {
      insertIdentity('user-1', 'apple', 'apple-sub-1', RELAY);
      const token = await tokenFor('user-1', 'member@example.com');

      const response = await call('POST', '/account/link/apple', { body: await appleToken(), token });

      expect(response.status).toBe(200);
      expect(response.body.data.waysIn[2]).toEqual({ type: 'apple', connected: true, detail: RELAY });
      expect(identities()).toHaveLength(1);
      expect(sessions()).toEqual([]);
    });

    it('refuses an Apple ID that signs in to another account, and moves nothing', async () => {
      insertUser('user-2', 'someone@example.com');
      insertIdentity('user-2', 'apple', 'apple-sub-1', RELAY);
      const token = await tokenFor('user-1', 'member@example.com');

      const response = await call('POST', '/account/link/apple', { body: await appleToken(), token });

      expect(response.status).toBe(409);
      expect(response.body.code).toBe('IDENTITY_IN_USE');
      expect(response.body.error).toBe(
        'This Apple ID already signs in to another account. Sign in with it and delete that account first, or use a different Apple ID.',
      );
      expect(identities()).toEqual([
        { user_id: 'user-2', provider: 'apple', provider_user_id: 'apple-sub-1', email: RELAY },
      ]);
      expect(linkEvents()).toEqual([]);
    });

    it('refuses a second Apple ID on an account that already has one', async () => {
      insertIdentity('user-1', 'apple', 'apple-sub-other', RELAY);
      const token = await tokenFor('user-1', 'member@example.com');

      const response = await call('POST', '/account/link/apple', { body: await appleToken(), token });

      expect(response.status).toBe(409);
      expect(response.body.code).toBe('PROVIDER_ALREADY_CONNECTED');
      expect(identities().map(row => row.provider_user_id)).toEqual(['apple-sub-other']);
    });

    it('refuses a token whose nonce does not match, and a nonce used twice', async () => {
      const token = await tokenFor('user-1', 'member@example.com');
      const { identityToken } = await appleToken();
      const mismatched = await call('POST', '/account/link/apple', {
        body: { identityToken, nonce: 'a-different-nonce-value' },
        token,
      });
      expect(mismatched.status).toBe(401);
      expect(mismatched.body.error).toContain('nonce');

      const fresh = await appleToken();
      expect((await call('POST', '/account/link/apple', { body: fresh, token })).status).toBe(200);
      const replayed = await call('POST', '/account/link/apple', { body: fresh, token });
      expect(replayed.status).toBe(401);
      expect(replayed.body.error).toContain('already been used');
    });

    it('refuses a token made for another app, or expired', async () => {
      const token = await tokenFor('user-1', 'member@example.com');
      const otherApp = await call('POST', '/account/link/apple', { body: await appleToken({ aud: 'com.other.app' }), token });
      expect(otherApp.status).toBe(401);
      const expired = await call('POST', '/account/link/apple', {
        body: await appleToken({ exp: Math.floor(Date.now() / 1000) - 10 }),
        token,
      });
      expect(expired.status).toBe(401);
      expect(identities()).toEqual([]);
    });

    it('keeps the grant at Apple when the authorization code comes along', async () => {
      const token = await tokenFor('user-1', 'member@example.com');

      const response = await call('POST', '/account/link/apple', {
        body: { ...(await appleToken()), authorizationCode: 'apple-auth-code-1' },
        token,
      });

      expect(response.status).toBe(200);
      expect(response.body.data.appleGrant.status).toBe('open');
      const grant = sqlite.prepare(`SELECT user_id, status, refresh_token FROM apple_grants`).get() as any;
      expect(grant.user_id).toBe('user-1');
      expect(grant.status).toBe('open');
      // Sealed, never kept as it arrived.
      expect(grant.refresh_token).toBeTruthy();
      expect(grant.refresh_token).not.toBe('apple-refresh-token');

      // The code may be used once, and a used one connects nothing.
      sqlite.prepare(`DELETE FROM provider_identities`).run();
      const again = await call('POST', '/account/link/apple', {
        body: { ...(await appleToken()), authorizationCode: 'apple-auth-code-1' },
        token,
      });
      expect(again.status).toBe(401);
      expect(again.body.error).toContain('authorization code has already been used');
      expect(identities()).toEqual([]);
    });

    it('records a grant it cannot end when the Apple credentials are absent', async () => {
      delete (env as any).APPLE_PRIVATE_KEY;
      const token = await tokenFor('user-1', 'member@example.com');

      const response = await call('POST', '/account/link/apple', {
        body: { ...(await appleToken()), authorizationCode: 'apple-auth-code-2' },
        token,
      });

      expect(response.status).toBe(200);
      expect(response.body.data.appleGrant.status).toBe('not_configured');
      const grant = sqlite.prepare(`SELECT status, refresh_token FROM apple_grants`).get() as any;
      expect(grant).toEqual({ status: 'not_configured', refresh_token: null });
    });

    it('refuses an incomplete body', async () => {
      const token = await tokenFor('user-1', 'member@example.com');
      const response = await call('POST', '/account/link/apple', { body: { nonce: 'only-a-nonce-value' }, token });
      expect(response.status).toBe(400);
    });
  });

  describe('Google', () => {
    /** Start an authorization and answer its state. */
    const start = async (options: { token?: string; intent?: string; cookie?: string } = {}) => {
      const query = new URLSearchParams({ redirect_uri: REDIRECT });
      if (options.intent) query.set('intent', options.intent);
      return call('GET', `/oauth/google?${query.toString()}`, { token: options.token, cookie: options.cookie });
    };

    describe('GET /oauth/google?intent=link', () => {
      it('issues a state bound to the signed-in member, in the shape of the sign-in start', async () => {
        const token = await tokenFor('user-1', 'member@example.com');

        const response = await start({ token, intent: 'link' });

        expect(response.status).toBe(200);
        expect(response.body.success).toBe(true);
        expect(Object.keys(response.body.data).sort()).toEqual(['authUrl', 'state']);
        expect(response.body.data.authUrl).toContain('https://accounts.google.com/o/oauth2/v2/auth?');
        expect(response.body.data.authUrl).toContain(`state=${encodeURIComponent(response.body.data.state)}`);
        const row = sqlite.prepare(
          `SELECT intent, user_id, expires_at, created_at FROM oauth_authorization_states WHERE state = ?`
        ).get(response.body.data.state) as any;
        expect(row.intent).toBe('link');
        expect(row.user_id).toBe('user-1');
        // The same lifetime as a sign-in state: ten minutes.
        const lifetime = Date.parse(row.expires_at) - Date.now();
        expect(lifetime).toBeGreaterThan(590_000);
        expect(lifetime).toBeLessThanOrEqual(600_000);
      });

      it('refuses a link intent without an access token', async () => {
        const response = await start({ intent: 'link' });
        expect(response.status).toBe(401);
        expect(sqlite.prepare(`SELECT COUNT(*) AS count FROM oauth_authorization_states`).get()).toEqual({ count: 0 });
      });

      it('refuses an intent it does not know', async () => {
        const token = await tokenFor('user-1', 'member@example.com');
        const response = await start({ token, intent: 'merge' });
        expect(response.status).toBe(400);
      });

      it('issues a sign-in state when no intent is given', async () => {
        const response = await start();
        expect(response.status).toBe(200);
        const row = sqlite.prepare(
          `SELECT intent, user_id FROM oauth_authorization_states WHERE state = ?`
        ).get(response.body.data.state) as any;
        expect(row).toEqual({ intent: 'sign_in', user_id: null });
      });
    });

    describe('POST /account/link/google', () => {
      const link = async (token: string | undefined, state: string, body: Record<string, unknown> = {}) =>
        call('POST', '/account/link/google', {
          body: { code: 'google-code', state, redirect_uri: REDIRECT, ...body },
          token,
        });

      it('connects a Google account whose address differs, and answers the account summary', async () => {
        insertIdentity('user-1', 'apple', 'apple-sub-1', RELAY);
        const token = await tokenFor('user-1', 'member@example.com');
        const { state } = (await start({ token, intent: 'link' })).body.data;

        const response = await link(token, state);

        expect(response.status).toBe(200);
        expect(response.body.success).toBe(true);
        expect(response.body.data.user).toMatchObject({ id: 'user-1', email: 'member@example.com' });
        expect(response.body.data.waysIn).toEqual([
          { type: 'password', connected: false },
          { type: 'google', connected: true, detail: 'other.address@gmail.com' },
          { type: 'apple', connected: true, detail: RELAY },
        ]);
        expect(sessions()).toEqual([]);
        expect(accounts()).toEqual([{ id: 'user-1', email: 'member@example.com' }]);
        expect(identities()).toContainEqual(
          { user_id: 'user-1', provider: 'google', provider_user_id: 'google-sub-1', email: 'other.address@gmail.com' },
        );
        const events = linkEvents();
        expect(events).toHaveLength(1);
        expect(JSON.parse(events[0].event_data)).toMatchObject({ provider: 'google' });
        // The exchange carried the PKCE verifier of this state.
        const exchange = vi.mocked(fetch).mock.calls.find(([url]) => String(url) === 'https://oauth2.googleapis.com/token')!;
        const sent = new URLSearchParams(String((exchange[1] as RequestInit).body));
        expect(sent.get('code')).toBe('google-code');
        expect(sent.get('redirect_uri')).toBe(REDIRECT);
        expect(sent.get('code_verifier')).toBeTruthy();
      });

      it('refuses without an access token', async () => {
        const token = await tokenFor('user-1', 'member@example.com');
        const { state } = (await start({ token, intent: 'link' })).body.data;
        const response = await link(undefined, state);
        expect(response.status).toBe(401);
        expect(identities()).toEqual([]);
      });

      it('answers 200 again when the Google account is already connected to this account', async () => {
        insertIdentity('user-1', 'google', 'google-sub-1', 'other.address@gmail.com');
        const token = await tokenFor('user-1', 'member@example.com');
        const { state } = (await start({ token, intent: 'link' })).body.data;

        const response = await link(token, state);

        expect(response.status).toBe(200);
        expect(response.body.data.waysIn[1]).toEqual({ type: 'google', connected: true, detail: 'other.address@gmail.com' });
        expect(identities()).toHaveLength(1);
      });

      it('refuses a Google account that signs in to another account, and moves nothing', async () => {
        insertUser('user-2', 'other.address@gmail.com');
        insertIdentity('user-2', 'google', 'google-sub-1', 'other.address@gmail.com');
        const token = await tokenFor('user-1', 'member@example.com');
        const { state } = (await start({ token, intent: 'link' })).body.data;

        const response = await link(token, state);

        expect(response.status).toBe(409);
        expect(response.body.code).toBe('IDENTITY_IN_USE');
        expect(response.body.error).toBe(
          'This Google account already signs in to another account. Sign in with it and delete that account first, or use a different Google account.',
        );
        expect(identities().map(row => row.user_id)).toEqual(['user-2']);
      });

      it('refuses a second Google account on an account that already has one', async () => {
        insertIdentity('user-1', 'google', 'google-sub-other');
        const token = await tokenFor('user-1', 'member@example.com');
        const { state } = (await start({ token, intent: 'link' })).body.data;

        const response = await link(token, state);

        expect(response.status).toBe(409);
        expect(response.body.code).toBe('PROVIDER_ALREADY_CONNECTED');
        expect(identities().map(row => row.provider_user_id)).toEqual(['google-sub-other']);
      });

      it('refuses a link state issued to someone else', async () => {
        insertUser('user-2', 'someone@example.com');
        const theirs = await tokenFor('user-2', 'someone@example.com');
        const { state } = (await start({ token: theirs, intent: 'link' })).body.data;
        const mine = await tokenFor('user-1', 'member@example.com');

        const response = await link(mine, state);

        expect(response.status).toBe(400);
        expect(response.body.code).toBe('INVALID_STATE');
        expect(identities()).toEqual([]);
      });

      it('refuses a sign-in state', async () => {
        const { state } = (await start({ cookie: 'oauth_session=browser-1' })).body.data;
        const token = await tokenFor('user-1', 'member@example.com');

        const response = await link(token, state);

        expect(response.status).toBe(400);
        expect(response.body.code).toBe('INVALID_STATE');
      });

      it('refuses a state used twice, an expired one and one for another redirect', async () => {
        const token = await tokenFor('user-1', 'member@example.com');
        const first = (await start({ token, intent: 'link' })).body.data.state;
        expect((await link(token, first)).status).toBe(200);
        const reused = await link(token, first);
        expect(reused.status).toBe(400);
        expect(reused.body.code).toBe('INVALID_STATE');

        const expired = (await start({ token, intent: 'link' })).body.data.state;
        sqlite.prepare(`UPDATE oauth_authorization_states SET expires_at = ? WHERE state = ?`)
          .run(new Date(Date.now() - 1000).toISOString(), expired);
        const late = await link(token, expired);
        expect(late.status).toBe(400);
        expect(late.body.code).toBe('INVALID_STATE');

        const elsewhere = (await start({ token, intent: 'link' })).body.data.state;
        const wrongRedirect = await link(token, elsewhere, { redirect_uri: 'https://evil.example/cb' });
        expect(wrongRedirect.status).toBe(400);
        expect(wrongRedirect.body.code).toBe('INVALID_STATE');
      });

      it('refuses an incomplete body', async () => {
        const token = await tokenFor('user-1', 'member@example.com');
        const response = await call('POST', '/account/link/google', { body: { code: 'google-code' }, token });
        expect(response.status).toBe(400);
      });
    });

    describe('the sign-in callback', () => {
      it('refuses a link state, even with the browser session it was issued with', async () => {
        const token = await tokenFor('user-1', 'member@example.com');
        const { state } = (await start({ token, intent: 'link', cookie: 'oauth_session=browser-1' })).body.data;

        const query = new URLSearchParams({ code: 'google-code', state, redirect_uri: REDIRECT });
        const response = await call('GET', `/oauth/google/callback?${query.toString()}`, { cookie: 'oauth_session=browser-1' });

        expect(response.status).toBe(400);
        expect(sessions()).toEqual([]);
        expect(identities()).toEqual([]);
      });

      it('still signs in with a sign-in state', async () => {
        googleUser = { id: 'google-sub-9', email: 'new.member@gmail.com', verified_email: true, name: 'New' };
        const { state } = (await start({ cookie: 'oauth_session=browser-1' })).body.data;

        const query = new URLSearchParams({ code: 'google-code', state, redirect_uri: REDIRECT });
        const response = await call('GET', `/oauth/google/callback?${query.toString()}`, { cookie: 'oauth_session=browser-1' });

        expect(response.status).toBe(200);
        expect(response.body.data.accessToken).toBeTruthy();
        expect(response.body.data.accountCreated).toBe(true);
      });
    });
  });

  describe('rate limiting, as for the sign-in routes', () => {
    const addRule = (ruleType: 'per_ip' | 'per_email', maxAttempts = 2) => sqlite.prepare(
      `INSERT INTO rate_limit_rules (project_id, rule_type, window_seconds, max_attempts, block_duration_seconds, enabled)
       VALUES (?, ?, 300, ?, 300, 1)`
    ).run(PROJECT_ID, ruleType, maxAttempts);
    const attempts = () => sqlite.prepare(
      `SELECT attempt_type, email, ip_address, success, user_id FROM auth_attempts ORDER BY created_at`
    ).all() as any[];
    const badApple = async () => ({ ...(await appleToken()), nonce: 'a-nonce-that-does-not-match' });

    it('records the Apple link attempts and blocks the IP after too many failures', async () => {
      addRule('per_ip');
      const token = await tokenFor('user-1', 'member@example.com');
      const ip = '203.0.113.7';

      expect((await call('POST', '/account/link/apple', { body: await badApple(), token, ip })).status).toBe(401);
      expect((await call('POST', '/account/link/apple', { body: await badApple(), token, ip })).status).toBe(401);
      const blocked = await call('POST', '/account/link/apple', { body: await appleToken(), token, ip });

      expect(blocked.status).toBe(429);
      expect(identities()).toEqual([]);
      expect(attempts()).toEqual([
        { attempt_type: 'oauth', email: 'member@example.com', ip_address: ip, success: 0, user_id: null },
        { attempt_type: 'oauth', email: 'member@example.com', ip_address: ip, success: 0, user_id: null },
      ]);
      // Another address is not blocked.
      expect((await call('POST', '/account/link/apple', { body: await appleToken(), token, ip: '203.0.113.8' })).status).toBe(200);
      expect(attempts().at(-1)).toEqual(
        { attempt_type: 'oauth', email: 'member@example.com', ip_address: '203.0.113.8', success: 1, user_id: 'user-1' },
      );
    });

    it('keys a per-email rule on the signed-in account, so one member does not block another', async () => {
      addRule('per_email');
      insertUser('user-2', 'someone@example.com');
      const mine = await tokenFor('user-1', 'member@example.com');
      const theirs = await tokenFor('user-2', 'someone@example.com');
      const ip = '203.0.113.9';

      await call('POST', '/account/link/apple', { body: await badApple(), token: mine, ip });
      await call('POST', '/account/link/apple', { body: await badApple(), token: mine, ip });

      expect((await call('POST', '/account/link/apple', { body: await appleToken(), token: mine, ip })).status).toBe(429);
      expect((await call('POST', '/account/link/apple', { body: await appleToken({ sub: 'apple-sub-2' }), token: theirs, ip })).status).toBe(200);
    });

    it('blocks the Google link after too many failures', async () => {
      addRule('per_ip');
      const token = await tokenFor('user-1', 'member@example.com');
      const ip = '203.0.113.10';
      const link = (state: string) => call('POST', '/account/link/google', {
        body: { code: 'google-code', state, redirect_uri: REDIRECT }, token, ip,
      });

      expect((await link('not-a-state')).status).toBe(400);
      expect((await link('not-a-state-either')).status).toBe(400);
      const { state } = (await call('GET', `/oauth/google?redirect_uri=${encodeURIComponent(REDIRECT)}&intent=link`, { token, ip: '198.51.100.1' })).body.data;
      const blocked = await link(state);

      expect(blocked.status).toBe(429);
      expect(identities()).toEqual([]);
      expect(attempts().filter(row => row.ip_address === ip).map(row => row.success)).toEqual([0, 0]);
    });

    it('blocks starting a Google link after too many failures', async () => {
      addRule('per_ip');
      const token = await tokenFor('user-1', 'member@example.com');
      const ip = '203.0.113.11';
      const startLink = (redirect: string) =>
        call('GET', `/oauth/google?redirect_uri=${encodeURIComponent(redirect)}&intent=link`, { token, ip });

      expect((await startLink('https://evil.example/cb')).status).toBe(400);
      expect((await startLink('https://evil.example/cb')).status).toBe(400);
      expect((await startLink(REDIRECT)).status).toBe(429);
      expect(attempts().map(row => [row.attempt_type, row.email, row.success])).toEqual([
        ['oauth', 'member@example.com', 0],
        ['oauth', 'member@example.com', 0],
      ]);
      expect(sqlite.prepare(`SELECT COUNT(*) AS count FROM oauth_authorization_states`).get()).toEqual({ count: 0 });
    });
  });

  describe('Google sign-in through the redirect', () => {
    it('refuses an account whose address was never confirmed, and leaves it as it was', async () => {
      sqlite.prepare(`UPDATE ${USER_TABLE} SET email_verified = 0, password_hash = ? WHERE id = 'user-1'`)
        .run(await hashPassword('StrongPass1'));
      sqlite.prepare(
        `INSERT INTO refresh_tokens (id, project_id, user_id, token_hash, expires_at, revoked)
         VALUES ('session-1', ?, 'user-1', 'hash-1', ?, 0)`
      ).run(PROJECT_ID, new Date(Date.now() + 86400000).toISOString());
      googleUser = { id: 'google-sub-1', email: 'member@example.com', verified_email: true, name: 'Member' };
      const started = await call('GET', `/oauth/google?redirect_uri=${encodeURIComponent(REDIRECT)}`, { cookie: 'oauth_session=browser-1' });

      const query = new URLSearchParams({ code: 'google-code', state: started.body.data.state, redirect_uri: REDIRECT });
      const response = await call('GET', `/oauth/google/callback?${query.toString()}`, { cookie: 'oauth_session=browser-1' });

      expect(response.status).toBe(401);
      expect(response.body.error).toMatch(/not confirmed yet/);
      // Nothing was linked, and the account kept its password and its sessions.
      expect(identities()).toEqual([]);
      const account = sqlite.prepare(`SELECT email_verified, password_hash FROM ${USER_TABLE} WHERE id = 'user-1'`).get() as any;
      expect(account.email_verified).toBe(0);
      expect(account.password_hash).toBeTruthy();
      const old = sqlite.prepare(`SELECT revoked FROM refresh_tokens WHERE id = 'session-1'`).get() as any;
      expect(old.revoked).toBe(0);
    });

    it('joins a confirmed account and keeps its password and its sessions', async () => {
      sqlite.prepare(`UPDATE ${USER_TABLE} SET password_hash = ? WHERE id = 'user-1'`).run(await hashPassword('StrongPass1'));
      sqlite.prepare(
        `INSERT INTO refresh_tokens (id, project_id, user_id, token_hash, expires_at, revoked)
         VALUES ('session-1', ?, 'user-1', 'hash-1', ?, 0)`
      ).run(PROJECT_ID, new Date(Date.now() + 86400000).toISOString());
      googleUser = { id: 'google-sub-1', email: 'member@example.com', verified_email: true, name: 'Member' };
      const started = await call('GET', `/oauth/google?redirect_uri=${encodeURIComponent(REDIRECT)}`, { cookie: 'oauth_session=browser-1' });

      const query = new URLSearchParams({ code: 'google-code', state: started.body.data.state, redirect_uri: REDIRECT });
      const response = await call('GET', `/oauth/google/callback?${query.toString()}`, { cookie: 'oauth_session=browser-1' });

      expect(response.status).toBe(200);
      expect(response.body.data.user.id).toBe('user-1');
      const account = sqlite.prepare(`SELECT email_verified, password_hash FROM ${USER_TABLE} WHERE id = 'user-1'`).get() as any;
      expect(account.password_hash).toBeTruthy();
      const old = sqlite.prepare(`SELECT revoked FROM refresh_tokens WHERE id = 'session-1'`).get() as any;
      expect(old.revoked).toBe(0);
      expect(identities()).toEqual([
        { user_id: 'user-1', provider: 'google', provider_user_id: 'google-sub-1', email: 'member@example.com' },
      ]);
    });
  });

  describe('ways in after a link', () => {
    it('disconnects a linked identity while another way in remains, and refuses the last one', async () => {
      const token = await tokenFor('user-1', 'member@example.com');
      insertIdentity('user-1', 'google', 'google-sub-1');
      expect((await call('POST', '/account/link/apple', { body: await appleToken(), token })).status).toBe(200);

      const offGoogle = await call('POST', '/account/provider/disconnect', { body: { provider: 'google' }, token });
      expect(offGoogle.status).toBe(200);

      const summary = await call('GET', '/account', { token });
      expect(summary.body.data.waysIn).toEqual([
        { type: 'password', connected: false },
        { type: 'google', connected: false },
        { type: 'apple', connected: true, detail: RELAY },
      ]);

      // Apple is now the only way in.
      const offApple = await call('POST', '/account/provider/disconnect', { body: { provider: 'apple' }, token });
      expect(offApple.status).toBe(400);
      expect(offApple.body.error).toContain('Set a password before you disconnect this');
      expect(identities().map(row => row.provider)).toEqual(['apple']);
    });

    it('can connect Apple again once it was disconnected', async () => {
      sqlite.prepare(`UPDATE ${USER_TABLE} SET password_hash = ? WHERE id = 'user-1'`).run(await hashPassword('StrongPass1'));
      const token = await tokenFor('user-1', 'member@example.com');
      expect((await call('POST', '/account/link/apple', { body: await appleToken(), token })).status).toBe(200);
      expect((await call('POST', '/account/provider/disconnect', { body: { provider: 'apple' }, token })).status).toBe(200);

      const again = await call('POST', '/account/link/apple', { body: await appleToken(), token });

      expect(again.status).toBe(200);
      expect(again.body.data.waysIn[2]).toEqual({ type: 'apple', connected: true, detail: RELAY });
    });
  });
});
