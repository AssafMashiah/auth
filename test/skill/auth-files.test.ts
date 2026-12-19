import type { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthError, createAuthClient, createSession } from '../../skills/auth-service/assets/auth-client';
import { createAuthServer } from '../../skills/auth-service/assets/auth-server';
import service from '../../src/index';
import { oauthService } from '../../src/services/oauth-service';
import type { Env } from '../../src/types';
import { adminApi, insertAdmin } from '../helpers/admin-api';
import { d1, insertProject, migratedDatabase } from '../helpers/sqlite-d1';

const SERVICE = 'https://auth.example.com';
const APP = 'https://shop.example.com';
const PASSWORD = 'Long-enough-1';
const config = { url: SERVICE, project: 'app_one' };

/** The files that the skill puts into an app, in front of the whole service. */
describe('The files of the skill', () => {
  let sqlite: DatabaseSync;
  let env: Env;
  let calls: Request[];
  let down: boolean;

  beforeEach(async () => {
    sqlite = migratedDatabase();
    env = { DB: d1(sqlite), ENCRYPTION_KEY: 'fixture-encryption-key-32-chars!' } as unknown as Env;
    await insertAdmin(sqlite, 'root', 'super_admin');
    insertProject(sqlite, 'app_one', 'app-one');
    const api = adminApi(() => env);
    await api.asSession('root', 'PUT', '/projects/app_one', { siteUrl: APP, redirectUrls: [`${APP}/auth/callback`] });
    await api.asSession('root', 'POST', '/projects/app_one/oauth', { providerName: 'google', clientId: 'gid', clientSecret: 'hush', enabled: true });
    calls = [];
    down = false;
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      const request = new Request(input, init);
      calls.push(request.clone());
      if (down) throw new TypeError('fetch failed');
      return service.fetch(request, env);
    });
  });
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); sqlite.close(); });

  const client = createAuthClient(config);
  const server = createAuthServer(config);

  /** What a browser keeps between requests to the app. */
  const jar = () => {
    const cookies = new Map<string, string>();
    const keep = (lines: string[]) => {
      for (const line of lines) {
        const [pair, ...rules] = line.split('; ');
        const at = pair.indexOf('=');
        if (rules.includes('Max-Age=0')) cookies.delete(pair.slice(0, at)); else cookies.set(pair.slice(0, at), pair.slice(at + 1));
      }
    };
    return {
      cookies,
      keep,
      take(response: Response) { keep(response.headers.getSetCookie()); return response; },
      request: (path: string, init: RequestInit = {}) => new Request(`${APP}${path}`, {
        ...init, headers: { ...(init.headers as object), Cookie: [...cookies].map(([name, value]) => `${name}=${value}`).join('; ') },
      }),
    };
  };
  const post = (body?: object, origin = APP) => ({
    method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, ...(body && { body: JSON.stringify(body) }),
  });
  const signedIn = async () => {
    const browser = jar();
    const { refreshToken } = await client.register('dana@example.com', PASSWORD, 'Dana');
    const response = browser.take(await server.session(browser.request('/auth/session', post({ refreshToken }))));
    expect(response.status).toBe(200);
    return browser;
  };

  describe('auth-client', () => {
    it('registers, signs in and says what went wrong', async () => {
      expect((await client.register('dana@example.com', PASSWORD, 'Dana')).user).toMatchObject({ email: 'dana@example.com' });
      const { accessToken } = await client.signIn('dana@example.com', PASSWORD);
      expect(await client.me(accessToken)).toMatchObject({ email: 'dana@example.com', displayName: 'Dana' });
      const wrong = await client.signIn('dana@example.com', 'nope').catch((error) => error);
      expect(wrong).toBeInstanceOf(AuthError);
      expect(wrong).toMatchObject({ message: 'Invalid credentials', status: 401 });
      // No account, so the service has no email to send, and says nothing about it.
      await client.forgotPassword('nobody@example.com');
      await expect(client.resetPassword('made-up', PASSWORD)).rejects.toBeInstanceOf(AuthError);
      await expect(client.confirmEmail('made-up')).rejects.toBeInstanceOf(AuthError);
    });

    it('keeps a session for an app without a server', async () => {
      const kept = new Map<string, string>();
      const storage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => { kept.set(k, v); }, removeItem: (k: string) => { kept.delete(k); } };
      const session = createSession(client, storage);
      expect(await session.user()).toBeNull();
      await session.start(await client.register('dana@example.com', PASSWORD));
      expect(await session.user()).toMatchObject({ email: 'dana@example.com' });

      // A reload: only the storage is left. Two callers at once ask for one new token.
      const reloaded = createSession(client, storage);
      calls.length = 0;
      const [one, two] = await Promise.all([reloaded.accessToken(), reloaded.accessToken()]);
      expect(one).toBe(two);
      expect(calls.filter((call) => call.url.endsWith('/refresh'))).toHaveLength(1);

      const before = [...kept.values()];
      down = true;
      await expect(createSession(client, storage).user()).rejects.toThrow();
      expect([...kept.values()]).toEqual(before);
      down = false;

      await reloaded.end();
      expect(kept.size).toBe(0);
      expect(await reloaded.user()).toBeNull();
    });

    it('gets a new access token when the app refuses the old one, and only once', async () => {
      const kept = new Map<string, string>();
      const session = createSession(client, { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => { kept.set(k, v); }, removeItem: (k) => { kept.delete(k); } });
      await session.start(await client.register('dana@example.com', PASSWORD));
      const seen: Array<string | null> = [];
      const real = globalThis.fetch;
      vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
        if (!String(input).startsWith('https://api.')) return real(input, init);
        seen.push(new Headers(init?.headers).get('Authorization'));
        return new Response(null, { status: 401 });
      });
      expect((await session.fetch('https://api.example.com/orders')).status).toBe(401);
      expect(seen).toHaveLength(2);
      expect(seen[0]).toMatch(/^Bearer ey/);
    });
  });

  describe('auth-server', () => {
    it('keeps the session in cookies that scripts cannot read', async () => {
      const browser = jar();
      const { refreshToken } = await client.register('dana@example.com', PASSWORD);
      const response = await server.session(browser.request('/auth/session', post({ refreshToken })));
      for (const line of response.headers.getSetCookie()) expect(line).toMatch(/HttpOnly.*Secure.*SameSite=Lax/);
      expect(await response.text()).not.toContain('ey');
      browser.take(response);
      const { user, setCookies } = await server.user(browser.request('/'));
      expect(user).toMatchObject({ email: 'dana@example.com' });
      expect(setCookies).toEqual([]);
    });

    it('takes a session only from its own pages, and only a real one', async () => {
      const { refreshToken } = await client.register('dana@example.com', PASSWORD);
      const other = await server.session(new Request(`${APP}/auth/session`, post({ refreshToken }, 'https://evil.example')));
      expect(other.status).toBe(403);
      expect(other.headers.getSetCookie()).toEqual([]);
      for (const body of [{ refreshToken: 'made-up' }, {}, undefined]) {
        const response = await server.session(new Request(`${APP}/auth/session`, post(body)));
        expect(response.status).toBe(401);
        expect(response.headers.getSetCookie()).toEqual([]);
      }
    });

    it('refreshes when the access token is gone, and passes the new cookie on', async () => {
      const browser = await signedIn();
      const before = browser.cookies.get('auth_refresh');
      browser.cookies.delete('auth_access');
      const result = await server.user(browser.request('/'));
      expect(result.user).toMatchObject({ email: 'dana@example.com' });
      browser.keep(result.setCookies);
      expect(browser.cookies.get('auth_refresh')).not.toBe(before);
      // The page behind a proxy reads the cookies of this very request.
      expect((await server.user({ headers: result.requestHeaders })).setCookies).toEqual([]);
    });

    it('signs out when the session ended, and not when the service is down', async () => {
      const browser = await signedIn();
      browser.cookies.set('auth_access', 'stale');
      down = true;
      await expect(server.user(browser.request('/'))).rejects.toThrow();
      down = false;
      browser.cookies.set('auth_refresh', 'stale');
      const result = await server.user(browser.request('/'));
      expect(result.user).toBeNull();
      browser.keep(result.setCookies);
      expect(browser.cookies.size).toBe(0);
      calls.length = 0;
      expect(await server.user(browser.request('/'))).toMatchObject({ user: null, setCookies: [] });
      expect(calls).toHaveLength(0);
    });

    it('signs out, from its own pages only', async () => {
      const browser = await signedIn();
      expect((await server.signOut(browser.request('/auth/sign-out', post(undefined, 'https://evil.example')))).status).toBe(403);
      const refresh = browser.cookies.get('auth_refresh')!;
      browser.take(await server.signOut(browser.request('/auth/sign-out', post())));
      expect(browser.cookies.size).toBe(0);
      await expect(client.refresh(refresh)).rejects.toMatchObject({ status: 401 });
    });

    const google = async (query: (state: string) => Record<string, string>, start = '/auth/google') => {
      const browser = jar();
      const started = browser.take(await server.start(browser.request(start), 'google'));
      expect(started.status).toBe(302);
      const at = new URL(started.headers.get('Location')!);
      expect(at.host).toBe('accounts.google.com');
      expect(at.searchParams.get('redirect_uri')).toBe(`${APP}/auth/callback`);
      const back = new URLSearchParams(query(at.searchParams.get('state')!));
      return { browser, response: browser.take(await server.callback(browser.request(`/auth/callback?${back}`))) };
    };
    const member = async () => {
      const session = await client.register('dana@example.com', PASSWORD);
      vi.spyOn(oauthService, 'handleCallback').mockResolvedValue({ ...session, accountCreated: false } as any);
    };

    it('signs in with a provider and goes back to where the person was', async () => {
      await member();
      const { browser, response } = await google((state) => ({ code: 'abc', state }), '/auth/google?next=/cart%3Fid%3D1');
      expect(response.headers.get('Location')).toBe(`${APP}/cart?id=1`);
      expect([...browser.cookies.keys()].sort()).toEqual(['auth_access', 'auth_refresh']);
      expect((await server.user(browser.request('/'))).user).toMatchObject({ email: 'dana@example.com' });
    });

    it.each(['https://evil.example', '//evil.example', '/\\evil.example', '/\t/evil.example', 'javascript:alert(1)'])('never leaves the app for %j', async (next) => {
      await member();
      const { response } = await google((state) => ({ code: 'abc', state }), `/auth/google?next=${encodeURIComponent(next)}`);
      expect(new URL(response.headers.get('Location')!).origin).toBe(APP);
    });

    it('goes back to the sign-in page when the person said no, or the answer is not ours', async () => {
      await member();
      const no = await google((state) => ({ error: 'access_denied', state }));
      expect(no.response.headers.get('Location')).toBe(`${APP}/sign-in?error=cancelled`);
      const forged = await google(() => ({ code: 'abc', state: 'other' }));
      expect(forged.response.headers.get('Location')).toBe(`${APP}/sign-in?error=failed`);
      expect(forged.browser.cookies.size).toBe(0);
      expect(oauthService.handleCallback).not.toHaveBeenCalled();
      const alone = await server.callback(new Request(`${APP}/auth/callback?code=abc&state=x`));
      expect(alone.headers.get('Location')).toBe(`${APP}/sign-in?error=failed`);
    });

    it('says when a provider is not set up', async () => {
      const response = await server.start(new Request(`${APP}/auth/github`), 'github');
      expect(response.headers.get('Location')).toBe(`${APP}/sign-in?error=failed`);
    });
  });
});
