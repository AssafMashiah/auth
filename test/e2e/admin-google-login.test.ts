import type { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../../src/types';
import { adminApi, insertAdmin } from '../helpers/admin-api';
import { d1, migratedDatabase } from '../helpers/sqlite-d1';

/**
 * Signing in to the admin manager with Google, over the real service. Only Google is mocked: its token
 * endpoint and its published keys.
 */
const CLIENT_ID = 'admin-client.apps.googleusercontent.com';
const COOKIE = '__Host-admin_google';

const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');

describe('admin sign-in with Google', () => {
  let sqlite: DatabaseSync;
  let env: Env;
  let keys: CryptoKeyPair;
  let publicKey: any;
  let claims: Record<string, unknown>;
  let tokenRequests: URLSearchParams[];
  let tokenStatus: number;
  const api = adminApi(() => env);

  const idToken = async () => {
    const body = `${encode({ alg: 'RS256', kid: 'test-key' })}.${encode(claims)}`;
    const signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', keys.privateKey, new TextEncoder().encode(body));
    return `${body}.${Buffer.from(signature).toString('base64url')}`;
  };

  /** Leave for Google: the address the browser is sent to and the cookie it keeps. */
  const start = async () => {
    const response = await api.send('GET', '/google/start', undefined, {});
    const location = new URL(response.headers.get('Location')!, 'http://localhost');
    const cookie = response.headers.getSetCookie().find(value => value.startsWith(`${COOKIE}=`)) ?? '';
    return { response, location, cookie };
  };

  /** Come back from Google. */
  const comeBack = (state: string, cookie: string, query = 'code=the-code') =>
    api.send('GET', `/google/callback?${query}&state=${encodeURIComponent(state)}`, undefined, {
      Cookie: cookie.split(';')[0],
    });

  const signIn = async (overrides: Record<string, unknown> = {}) => {
    const { location, cookie } = await start();
    claims = {
      iss: 'https://accounts.google.com',
      aud: CLIENT_ID,
      sub: 'google-root',
      email: 'root@example.com',
      email_verified: true,
      exp: Math.floor(Date.now() / 1000) + 600,
      nonce: location.searchParams.get('nonce'),
      ...overrides,
    };
    return comeBack(location.searchParams.get('state')!, cookie);
  };

  const sessionOf = (response: Response) => {
    const cookies = response.headers.getSetCookie();
    const pick = (name: string) => cookies.find(value => value.startsWith(`${name}=`) && !/Max-Age=0/.test(value))?.split(';')[0];
    return { session: pick('admin_session'), csrf: pick('admin_csrf') };
  };
  const expectRefused = (response: Response, error: string) => {
    expect(response.status).toBe(302);
    expect(response.headers.get('Location')).toBe(`/admin/login?error=${error}`);
    expect(sessionOf(response).session).toBeUndefined();
  };
  const admin = (id = 'root') => sqlite.prepare('SELECT * FROM admin_users WHERE id = ?').get(id) as any;

  beforeAll(async () => {
    keys = (await crypto.subtle.generateKey(
      { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
      true, ['sign', 'verify'],
    )) as CryptoKeyPair;
    publicKey = { ...(await crypto.subtle.exportKey('jwk', keys.publicKey)), kid: 'test-key' };
  });

  beforeEach(async () => {
    sqlite = migratedDatabase();
    await insertAdmin(sqlite, 'root', 'super_admin');
    await insertAdmin(sqlite, 'editor', 'admin');
    env = {
      DB: d1(sqlite), ADMIN_GOOGLE_CLIENT_ID: CLIENT_ID, ADMIN_GOOGLE_CLIENT_SECRET: 'the-client-secret',
    } as unknown as Env;
    tokenRequests = [];
    tokenStatus = 200;
    vi.stubGlobal('fetch', vi.fn(async (input: any, init?: any) => {
      const url = String(input);
      if (url === 'https://oauth2.googleapis.com/token') {
        tokenRequests.push(new URLSearchParams(String(init.body)));
        return Response.json(tokenStatus === 200 ? { id_token: await idToken() } : { error: 'invalid_grant' }, { status: tokenStatus });
      }
      if (url === 'https://www.googleapis.com/oauth2/v3/certs') return Response.json({ keys: [publicKey] });
      throw new Error(`Unexpected call to ${url}`);
    }));
  });

  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); sqlite.close(); });

  it('sends the browser to Google with a state, a nonce and PKCE', async () => {
    const { response, location, cookie } = await start();
    expect(response.status).toBe(302);
    expect(location.origin + location.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    const params = Object.fromEntries(location.searchParams);
    expect(params).toMatchObject({
      client_id: CLIENT_ID, response_type: 'code', scope: 'openid email profile', prompt: 'select_account',
      code_challenge_method: 'S256', redirect_uri: 'http://localhost/api/admin/google/callback',
    });
    for (const name of ['state', 'nonce', 'code_challenge']) expect(params[name]).toMatch(/^[\w-]{43}$/);
    expect(cookie).toMatch(/Path=\/; HttpOnly; Secure; SameSite=Lax; Max-Age=600$/);
    expect(location.href).not.toContain('the-client-secret');
  });

  it('signs an existing admin in and links the Google account', async () => {
    const response = await signIn({ email: 'Root@Example.com' });
    expect(response.status).toBe(302);
    expect(response.headers.get('Location')).toBe('/admin/login?signed_in=google');
    expect(admin().google_sub).toBe('google-root');
    expect(admin().last_login_at).not.toBeNull();

    const { session, csrf } = sessionOf(response);
    const whoami = (await (await api.send('GET', '/whoami', undefined, { Cookie: `${session}; ${csrf}` })).json()) as any;
    expect(whoami.data.admin).toMatchObject({ id: 'root', role: 'super_admin' });
    const write = await api.send('POST', '/projects', { name: 'App One' }, {
      Cookie: `${session}; ${csrf}`, 'X-CSRF-Token': csrf!.split('=')[1],
    });
    expect(write.status).toBe(200);

    expect(Object.fromEntries(tokenRequests[0])).toMatchObject({
      code: 'the-code', client_id: CLIENT_ID, client_secret: 'the-client-secret', grant_type: 'authorization_code',
      redirect_uri: 'http://localhost/api/admin/google/callback', code_verifier: expect.stringMatching(/^[\w-]{43}$/),
    });
    const cleared = response.headers.getSetCookie().find(value => value.startsWith(`${COOKIE}=`));
    expect(cleared).toContain('Max-Age=0');
  });

  it('afterwards goes by the Google account and not by the address', async () => {
    await signIn();
    expect((await signIn({ email: 'moved@example.com' })).headers.get('Location')).toBe('/admin/login?signed_in=google');
    expectRefused(await signIn({ sub: 'somebody-else' }), 'google_no_admin');
    expect(admin().google_sub).toBe('google-root');
  });

  it('refuses an unknown, an unverified and a disabled account, and creates nobody', async () => {
    expectRefused(await signIn({ email: 'stranger@example.com', sub: 'stranger' }), 'google_no_admin');
    expectRefused(await signIn({ email_verified: false }), 'google_no_admin');
    sqlite.exec(`UPDATE admin_users SET enabled = 0 WHERE id = 'root'`);
    expectRefused(await signIn(), 'google_no_admin');
    expect(admin().google_sub).toBeNull();
    sqlite.exec(`UPDATE admin_users SET google_sub = 'google-root' WHERE id = 'root'`);
    expectRefused(await signIn(), 'google_no_admin');
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM admin_users').get()).toEqual({ n: 2 });
  });

  it('refuses an answer this browser did not ask for', async () => {
    const { location, cookie } = await start();
    const state = location.searchParams.get('state')!;
    expectRefused(await comeBack('another-state', cookie), 'google_expired');
    expectRefused(await comeBack(state, ''), 'google_expired');
    expectRefused(await comeBack(state, `${COOKIE}=garbage`), 'google_expired');
    expect(tokenRequests).toHaveLength(0);
  });

  it('refuses a token for another app, with another nonce, or that is too old', async () => {
    expectRefused(await signIn({ aud: 'another-client' }), 'google_failed');
    expectRefused(await signIn({ nonce: 'another-nonce' }), 'google_failed');
    expectRefused(await signIn({ nonce: undefined }), 'google_failed');
    expectRefused(await signIn({ exp: 1 }), 'google_failed');
  });

  it('says so when the person cancels or Google refuses the code', async () => {
    const { location, cookie } = await start();
    expectRefused(await comeBack(location.searchParams.get('state')!, cookie, 'error=access_denied'), 'google_cancelled');
    tokenStatus = 400;
    expectRefused(await signIn(), 'google_failed');
  });

  it('writes down each sign-in and each refusal, without the address of a stranger', async () => {
    await signIn();
    await signIn({ email: 'stranger@example.com', sub: 'stranger' });
    const rows = sqlite.prepare(`SELECT * FROM audit_logs ORDER BY rowid`).all() as any[];
    expect(rows.map(row => [row.event_status, row.admin_user_id, JSON.parse(row.event_data).action])).toEqual([
      ['success', 'root', 'google_linked'], ['success', 'root', 'login'], ['failure', null, 'google_login_refused'],
    ]);
    expect(JSON.stringify(rows[2])).not.toContain('stranger@example.com');
  });

  it('is not offered until it is set up', async () => {
    const options = async () => ((await (await api.send('GET', '/login-options', undefined, {})).json()) as any).data;
    expect(await options()).toEqual({ google: true, password: true });
    delete (env as any).ADMIN_GOOGLE_CLIENT_SECRET;
    expect(await options()).toEqual({ google: false, password: true });
    const { response } = await start();
    expectRefused(response, 'google_unavailable');
  });

  describe('changing an admin', () => {
    it('drops the Google account when the address changes, and only then', async () => {
      await signIn();
      await api.asSession('root', 'PUT', '/users/root', { email: 'root@example.com', displayName: 'Root' });
      expect(admin().google_sub).toBe('google-root');
      const response = await api.asSession('root', 'PUT', '/users/root', { email: 'new@example.com' });
      expect(admin().google_sub).toBeNull();
      expect(JSON.stringify(await response.json())).not.toContain('google-root');
    });

    it('takes only the fields meant to be edited', async () => {
      await api.asSession('root', 'PUT', '/users/editor', { displayName: 'Ed', passwordHash: 'mine', googleSub: 'mine' });
      expect(admin('editor')).toMatchObject({ display_name: 'Ed', password_hash: 'x', google_sub: null });
    });

    it('adds an admin without a password, who can only come in with Google', async () => {
      const response = await api.asSession('root', 'POST', '/users', {
        email: 'new@example.com', displayName: 'New', role: 'admin',
      });
      expect(response.status).toBe(200);
      for (const password of ['', 'x', '!']) {
        const login = await api.send('POST', '/login', { email: 'new@example.com', password }, {});
        expect(login.status).toBeGreaterThanOrEqual(400);
      }
      const google = await signIn({ email: 'new@example.com', sub: 'google-new' });
      expect(google.headers.get('Location')).toBe('/admin/login?signed_in=google');
    });

    it('still asks for a password when Google is not set up', async () => {
      delete (env as any).ADMIN_GOOGLE_CLIENT_ID;
      const body = { email: 'new@example.com', displayName: 'New', role: 'admin' };
      expect((await api.asSession('root', 'POST', '/users', body)).status).toBe(400);
    });
  });

  describe('with passwords switched off', () => {
    const PASSWORD = 'a-long-enough-password';
    beforeEach(async () => {
      await api.asSession('root', 'POST', '/users', { email: 'pw@example.com', password: PASSWORD, displayName: 'P', role: 'admin' });
      expect((await api.send('POST', '/login', { email: 'pw@example.com', password: PASSWORD }, {})).status).toBe(200);
      env.ADMIN_PASSWORD_LOGIN = 'off';
    });

    it('refuses a right password, and a password change', async () => {
      expect((await api.send('POST', '/login', { email: 'pw@example.com', password: PASSWORD }, {})).status).toBe(403);
      const change = { currentPassword: PASSWORD, newPassword: 'another-long-password' };
      expect((await api.asSession('root', 'POST', '/users/root/change-password', change)).status).toBe(403);
      const options = (await (await api.send('GET', '/login-options', undefined, {})).json()) as any;
      expect(options.data).toEqual({ google: true, password: false });
    });

    describe('and a service account named', () => {
      const login = (email: string, password = PASSWORD) => api.send('POST', '/login', { email, password }, {});
      beforeEach(() => { env.ADMIN_PASSWORD_SERVICE_ACCOUNTS = ' other@example.com , PW@example.com '; });

      it('lets that account in, with a session that works', async () => {
        const response = await login('pw@example.com');
        expect(response.status).toBe(200);
        const cookies = response.headers.getSetCookie().map(value => value.split(';')[0]);
        const read = await api.send('GET', '/projects', undefined, { Cookie: cookies.join('; ') });
        expect(read.status).toBe(200);
      });

      it('keeps everybody else out, and says the same for a wrong password', async () => {
        await insertAdmin(sqlite, 'someone', 'admin');
        const stranger = await login('someone@example.com');
        const wrong = await login('pw@example.com', 'not-the-password');
        expect(stranger.status).toBe(403);
        expect(wrong.status).toBe(403);
        expect(await wrong.json()).toEqual(await stranger.json());
      });

      it('keeps the form hidden and password changes closed', async () => {
        const options = (await (await api.send('GET', '/login-options', undefined, {})).json()) as any;
        expect(options.data).toEqual({ google: true, password: false });
        const change = { currentPassword: PASSWORD, newPassword: 'another-long-password' };
        expect((await api.asSession('root', 'POST', '/users/root/change-password', change)).status).toBe(403);
      });

      it('names nobody when it is empty', async () => {
        env.ADMIN_PASSWORD_SERVICE_ACCOUNTS = ' , ';
        expect((await login('pw@example.com')).status).toBe(403);
      });
    });

    it('stores no password for a new admin', async () => {
      await api.asSession('root', 'POST', '/users', { email: 'q@example.com', password: PASSWORD, displayName: 'Q', role: 'admin' });
      env.ADMIN_PASSWORD_LOGIN = 'on';
      expect((await api.send('POST', '/login', { email: 'q@example.com', password: PASSWORD }, {})).status).toBe(401);
    });

    it('keeps Google working, and the password comes back with the switch', async () => {
      expect((await signIn()).headers.get('Location')).toBe('/admin/login?signed_in=google');
      env.ADMIN_PASSWORD_LOGIN = 'on';
      expect((await api.send('POST', '/login', { email: 'pw@example.com', password: PASSWORD }, {})).status).toBe(200);
    });

    it('sets up the first super admin without a password', async () => {
      sqlite.exec('DELETE FROM admin_users');
      env.AUTH_BOOTSTRAP_SECRET = 'fixture-bootstrap';
      const headers = { 'X-Auth-Bootstrap-Secret': 'fixture-bootstrap' };
      const issued = (await (await api.send('POST', '/bootstrap', {}, headers)).json()) as any;
      const token = new URL(issued.data.setupUrl).searchParams.get('token');
      const done = await api.send('POST', '/bootstrap/complete', { token, email: 'first@example.com', displayName: 'First' }, headers);
      expect(done.status).toBe(201);
      expect((await signIn({ email: 'first@example.com' })).headers.get('Location')).toBe('/admin/login?signed_in=google');
    });
  });
});
