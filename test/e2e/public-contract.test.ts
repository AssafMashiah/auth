import type { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import app from '../../src/index';
import { emailService } from '../../src/services/email-service';
import type { Env } from '../../src/types';
import { d1, insertProject, migratedDatabase } from '../helpers/sqlite-d1';

/**
 * The answers live projects depend on, over the real service and a real database.
 *
 * A change to the admin API must leave every one of these as it is.
 */
const PROJECT = 'live_app';
const EMAIL = 'member@example.com';
const PASSWORD = 'Correct-horse-1';

describe('public auth contract', () => {
  let sqlite: DatabaseSync;
  let env: Env;

  const call = (method: string, path: string, body?: unknown, token?: string) =>
    app.fetch(
      new Request(`http://localhost/api/auth/${PROJECT}${path}`, {
        method,
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
      env,
    );

  const register = async () => {
    const response = await call('POST', '/register', { email: EMAIL, password: PASSWORD, displayName: 'Member' });
    return { response, body: (await response.json()) as any };
  };

  beforeEach(() => {
    sqlite = migratedDatabase();
    insertProject(sqlite, PROJECT, 'Live App');
    env = { DB: d1(sqlite), EMAIL_CONFIRMATION_BASE_URL: 'https://app.example.com' } as unknown as Env;
    vi.spyOn(emailService, 'sendConfirmationEmail').mockResolvedValue(undefined);
    vi.spyOn(emailService, 'sendPasswordResetEmail').mockResolvedValue(undefined);
  });

  afterEach(() => { vi.restoreAllMocks(); sqlite.close(); });

  it('register', async () => {
    const { response, body } = await register();
    expect(response.status).toBe(200);
    expect(body).toEqual({
      success: true,
      data: {
        user: expect.objectContaining({ id: expect.any(String), email: EMAIL, displayName: 'Member' }),
        accessToken: expect.any(String),
        refreshToken: expect.any(String),
      },
      message: body.message,
    });
    expect(Object.keys(body.data.user).sort()).toMatchSnapshot();
  });

  it('login, and a wrong password', async () => {
    await register();
    const response = await call('POST', '/login', { email: EMAIL, password: PASSWORD });
    const body = (await response.json()) as any;
    expect(response.status).toBe(200);
    expect(Object.keys(body.data).sort()).toEqual(['accessToken', 'refreshToken', 'user']);
    expect(Object.keys(body.data.user).sort()).toMatchSnapshot();

    const refused = await call('POST', '/login', { email: EMAIL, password: 'wrong' });
    expect(refused.status).toBe(401);
    expect(await refused.json()).toMatchSnapshot();
  });

  it('me, with and without a token', async () => {
    const { body } = await register();
    const response = await call('GET', '/me', undefined, body.data.accessToken);
    const me = (await response.json()) as any;
    expect(response.status).toBe(200);
    expect(Object.keys(me.data).sort()).toMatchSnapshot();

    const refused = await call('GET', '/me');
    expect(refused.status).toBe(401);
    expect(await refused.json()).toMatchSnapshot();
  });

  it('refresh rotates, then logout ends the session', async () => {
    const { body } = await register();
    const refreshed = await call('POST', '/refresh', { refreshToken: body.data.refreshToken });
    const next = (await refreshed.json()) as any;
    expect(refreshed.status).toBe(200);
    expect(Object.keys(next.data).sort()).toMatchSnapshot();

    const logout = await call('POST', '/logout', { refreshToken: next.data.refreshToken });
    expect(logout.status).toBe(200);
    expect(await logout.json()).toMatchSnapshot();
    expect((await call('POST', '/refresh', { refreshToken: next.data.refreshToken })).status).toBe(401);
  });

  it('forgot password answers the same for a known and an unknown address', async () => {
    await register();
    const known = await call('POST', '/forgot-password', { email: EMAIL });
    const unknown = await call('POST', '/forgot-password', { email: 'nobody@example.com' });
    expect(known.status).toBe(200);
    expect(await known.json()).toEqual(await unknown.json());
  });

  it('refuses an admin API token on a member route', async () => {
    const refused = await call('GET', '/me', undefined, 'aat_not-a-member-token');
    expect(refused.status).toBe(401);
  });
});
