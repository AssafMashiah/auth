import type { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import app from '../../src/index';
import type { Env } from '../../src/types';
import { insertAdmin } from '../helpers/admin-api';
import { d1, insertProject, migratedDatabase } from '../helpers/sqlite-d1';

/** Every admin route that reads a body, called as a signed-in super admin. */
const ADMIN_ROUTES: Array<[string, string]> = [
  ['POST', '/api/admin/tokens'],
  ['POST', '/api/admin/projects'],
  ['PUT', '/api/admin/projects/app_one'],
  ['POST', '/api/admin/projects/app_one/oauth'],
  ['POST', '/api/admin/users'],
  ['PUT', '/api/admin/users/root'],
  ['POST', '/api/admin/users/root/change-password'],
  ['POST', '/api/admin/projects/app_one/users'],
  ['PUT', '/api/admin/projects/app_one/users/user-1'],
  ['PATCH', '/api/admin/projects/app_one/users/user-1/status'],
  ['POST', '/api/admin/projects/app_one/import-supabase/validate'],
  ['POST', '/api/admin/projects/app_one/import-supabase/preview'],
  ['POST', '/api/admin/projects/app_one/import-supabase'],
  ['PUT', '/api/admin/projects/app_one/oauth/provider-1'],
  ['PUT', '/api/admin/settings'],
  ['POST', '/api/admin/email-providers'],
  ['PUT', '/api/admin/email-providers/provider-1'],
  ['PUT', '/api/admin/email-templates/verification'],
  ['PUT', '/api/admin/projects/app_one/email-templates/verification'],
];

/** Every public auth route that reads a body and needs no signed-in user. */
const PUBLIC_ROUTES: Array<[string, string]> = [
  ['POST', '/api/admin/login'],
  ['POST', '/api/admin/bootstrap/complete'],
  ['POST', '/api/auth/app_one/register'],
  ['POST', '/api/auth/app_one/login'],
  ['POST', '/api/auth/app_one/google'],
  ['POST', '/api/auth/app_one/apple'],
  ['POST', '/api/auth/app_one/refresh'],
  ['POST', '/api/auth/app_one/logout'],
  ['POST', '/api/auth/app_one/forgot-password'],
  ['POST', '/api/auth/app_one/reset-password'],
];

/** Bodies a client can send by mistake: text that is no JSON, and JSON that is no object. */
const MALFORMED_BODIES = ['not json', '{"open": ', 'null', '"text"', '42', 'true', '[]', '[{"name": "x"}]'];

describe('a request body that is no JSON object', () => {
  let sqlite: DatabaseSync;
  let env: Env;

  const send = (method: string, path: string, body: string, headers: Record<string, string> = {}) =>
    app.fetch(
      new Request(`http://localhost${path}`, {
        method,
        headers: { 'Content-Type': 'application/json', ...headers },
        body,
      }),
      env,
    );
  const asRoot = { Cookie: 'admin_session=root-session; admin_csrf=csrf', 'X-CSRF-Token': 'csrf' };

  beforeEach(async () => {
    sqlite = migratedDatabase();
    insertProject(sqlite, 'app_one', 'App One');
    sqlite.exec(`INSERT INTO app_one_users (id, email, password_hash) VALUES ('user-1', 'member@example.com', 'stored-hash')`);
    await insertAdmin(sqlite, 'root', 'super_admin');
    env = { DB: d1(sqlite), ENCRYPTION_KEY: 'fixture-encryption-key-32-chars!' } as unknown as Env;
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => { vi.restoreAllMocks(); sqlite.close(); });

  describe.each(ADMIN_ROUTES)('on the admin route %s %s', (method, path) => {
    it.each(MALFORMED_BODIES)('answers 400 to the body %s', async (body) => {
      const response = await send(method, path, body, asRoot);

      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ success: false, code: 'BAD_REQUEST' });
    });
  });

  describe.each(PUBLIC_ROUTES)('on the public route %s %s', (method, path) => {
    it.each(MALFORMED_BODIES)('answers 400 to the body %s', async (body) => {
      const response = await send(method, path, body);

      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ success: false, code: 'BAD_REQUEST' });
    });
  });

  it('changes no setting when the settings body is a string', async () => {
    const before = sqlite.prepare('SELECT * FROM system_settings ORDER BY key').all();

    await send('PUT', '/api/admin/settings', '"text"', asRoot);

    expect(sqlite.prepare('SELECT * FROM system_settings ORDER BY key').all()).toEqual(before);
  });
});
