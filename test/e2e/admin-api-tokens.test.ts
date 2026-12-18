import type { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../../src/types';
import { auditService } from '../../src/services/audit-service';
import { adminApi, insertAdmin } from '../helpers/admin-api';
import { d1, insertProject, migratedDatabase } from '../helpers/sqlite-d1';

describe('admin API tokens', () => {
  let sqlite: DatabaseSync;
  let env: Env;
  const api = adminApi(() => env);

  const create = async (admin: string, body: Record<string, unknown>) => {
    const response = await api.asSession(admin, 'POST', '/tokens', body);
    const json = (await response.json()) as any;
    return { response, data: json.data, json };
  };
  const token = async (admin: string, body: Record<string, unknown> = {}) =>
    (await create(admin, { name: 'cli', scope: 'write', ...body })).data.token as string;
  const tokenRow = () => sqlite.prepare('SELECT * FROM admin_api_tokens ORDER BY rowid DESC LIMIT 1').get() as any;
  const callRows = () =>
    (sqlite.prepare(`SELECT * FROM audit_logs WHERE event_type = 'admin_action' ORDER BY rowid`).all() as any[])
      .map(row => ({ ...row, data: JSON.parse(row.event_data) }))
      .filter(row => row.data.action === 'api_token_call');

  beforeEach(async () => {
    sqlite = migratedDatabase();
    insertProject(sqlite, 'app_one', 'App One');
    insertProject(sqlite, 'app_two', 'App Two');
    await insertAdmin(sqlite, 'root', 'super_admin');
    await insertAdmin(sqlite, 'editor', 'admin');
    await insertAdmin(sqlite, 'reader', 'viewer');
    env = { DB: d1(sqlite), ENCRYPTION_KEY: 'fixture-encryption-key-32-chars!' } as unknown as Env;
  });

  afterEach(() => { vi.restoreAllMocks(); sqlite.close(); });

  describe('creating', () => {
    it('shows the token once and stores only its hash', async () => {
      const { response, data } = await create('root', { name: 'laptop', scope: 'read' });
      expect(response.status).toBe(201);
      expect(response.headers.get('Cache-Control')).toBe('no-store');
      expect(data.token).toMatch(/^aat_[A-Za-z0-9_-]{40,}$/);
      expect(data).toMatchObject({ name: 'laptop', scope: 'read', projectId: null });
      expect(JSON.stringify(tokenRow())).not.toContain(data.token);

      const list = (await (await api.asSession('root', 'GET', '/tokens')).json()) as any;
      expect(list.data).toHaveLength(1);
      expect(JSON.stringify(list)).not.toContain(data.token);
      expect(JSON.stringify(list)).not.toContain(tokenRow().token_hash);
    });

    it('expires in 90 days unless told otherwise, and in a year at most', async () => {
      const days = (iso: string) => Math.round((Date.parse(iso) - Date.now()) / 86400_000);
      expect(days((await create('root', { name: 'a', scope: 'read' })).data.expiresAt)).toBe(90);
      expect(days((await create('root', { name: 'b', scope: 'read', expiresInDays: 7 })).data.expiresAt)).toBe(7);
      expect((await create('root', { name: 'c', scope: 'read', expiresInDays: 366 })).response.status).toBe(400);
    });

    it('refuses a missing name, an unknown scope and an unknown project', async () => {
      expect((await create('root', { scope: 'read' })).response.status).toBe(400);
      expect((await create('root', { name: 'a', scope: 'everything' })).response.status).toBe(400);
      expect((await create('root', { name: 'a', scope: 'read', projectId: 'nope' })).response.status).toBe(404);
    });

    it('needs a signed-in admin: a token cannot make another token', async () => {
      const response = await api.asToken(await token('root'), 'POST', '/tokens', { name: 'b', scope: 'write' });
      expect(response.status).toBe(403);
    });
  });

  describe('using', () => {
    it('works without a cookie or a CSRF token', async () => {
      const value = await token('root');
      expect((await api.asToken(value, 'GET', '/projects')).status).toBe(200);
      const created = await api.asToken(value, 'POST', '/projects', { name: 'App Three' });
      expect(created.status).toBe(200);
    });

    it('still asks a browser session for its CSRF token', async () => {
      const response = await api.send('POST', '/projects', { name: 'App Three' }, { Cookie: 'admin_session=root-session' });
      expect(response.status).toBe(403);
    });

    it('does not fall back to the cookie when the token is wrong', async () => {
      const response = await api.send('GET', '/projects', undefined, {
        Authorization: 'Bearer aat_wrong',
        Cookie: 'admin_session=root-session',
      });
      expect(response.status).toBe(401);
    });

    it('refuses an expired token', async () => {
      const value = await token('root');
      sqlite.prepare('UPDATE admin_api_tokens SET expires_at = ?').run(new Date(Date.now() - 1000).toISOString());
      expect((await api.asToken(value, 'GET', '/projects')).status).toBe(401);
    });

    it('refuses a token whose owner was disabled', async () => {
      const value = await token('editor');
      sqlite.exec(`UPDATE admin_users SET enabled = 0 WHERE id = 'editor'`);
      expect((await api.asToken(value, 'GET', '/projects')).status).toBe(401);
    });

    it('reads but does not write with the read scope', async () => {
      const value = await token('root', { scope: 'read' });
      expect((await api.asToken(value, 'GET', '/projects')).status).toBe(200);
      expect((await api.asToken(value, 'POST', '/projects', { name: 'App Three' })).status).toBe(403);
    });

    it('never does more than the current role of its owner', async () => {
      const value = await token('root');
      sqlite.exec(`UPDATE admin_users SET role = 'viewer' WHERE id = 'root'`);
      expect((await api.asToken(value, 'POST', '/projects', { name: 'App Three' })).status).toBe(403);
    });

    it('cannot manage admins or change an admin password', async () => {
      const value = await token('root');
      const body = { email: 'x@example.com', password: 'a-long-password', displayName: 'X', role: 'super_admin' };
      expect((await api.asToken(value, 'GET', '/users')).status).toBe(200);
      expect((await api.asToken(value, 'POST', '/users', body)).status).toBe(403);
      expect((await api.asToken(value, 'PUT', '/users/reader', { role: 'super_admin' })).status).toBe(403);
      expect((await api.asToken(value, 'DELETE', '/users/reader')).status).toBe(403);
      expect((await api.asToken(value, 'POST', '/users/root/change-password', {})).status).toBe(403);
    });

    it('says who it is', async () => {
      const value = await token('editor', { projectId: 'app_one' });
      const body = (await (await api.asToken(value, 'GET', '/whoami')).json()) as any;
      expect(body.data).toMatchObject({
        admin: { id: 'editor', role: 'admin' },
        token: { name: 'cli', scope: 'write', projectId: 'app_one' },
      });
      const session = (await (await api.asSession('root', 'GET', '/whoami')).json()) as any;
      expect(session.data).toMatchObject({ admin: { id: 'root' }, token: null });
    });

    it('notes when it was last used', async () => {
      const value = await token('root');
      expect(tokenRow().last_used_at).toBeNull();
      await api.asToken(value, 'GET', '/projects');
      expect(tokenRow().last_used_at).not.toBeNull();
    });
  });

  describe('limited to one project', () => {
    let value: string;
    beforeEach(async () => { value = await token('root', { projectId: 'app_one' }); });

    it('works on its own project', async () => {
      expect((await api.asToken(value, 'GET', '/projects/app_one')).status).toBe(200);
      expect((await api.asToken(value, 'GET', '/projects/app_one/users')).status).toBe(200);
      expect((await api.asToken(value, 'PUT', '/projects/app_one', { description: 'mine' })).status).toBe(200);
    });

    it('lists only its own project and its own audit log', async () => {
      const projects = (await (await api.asToken(value, 'GET', '/projects')).json()) as any;
      expect(projects.data.map((project: any) => project.id)).toEqual(['app_one']);

      sqlite.exec(`INSERT INTO audit_logs (project_id, event_type) VALUES ('app_one', 'user_login'), ('app_two', 'user_login')`);
      const logs = (await (await api.asToken(value, 'GET', '/audit-logs?projectId=app_two')).json()) as any;
      expect(new Set(logs.data.map((log: any) => log.projectId))).toEqual(new Set(['app_one']));
    });

    it.each([
      ['GET', '/projects/app_two'],
      ['GET', '/projects/app_two/users'],
      ['PUT', '/projects/app_two'],
      ['POST', '/projects'],
      ['DELETE', '/projects/app_one'],
      ['GET', '/settings'],
      ['PUT', '/settings'],
      ['GET', '/users'],
      ['GET', '/email-providers'],
      ['GET', '/email-templates'],
      ['PUT', '/email-templates/welcome'],
      ['GET', '/tokens'],
    ])('is refused %s %s', async (method, path) => {
      const response = await api.asToken(value, method, path, method === 'GET' ? undefined : { name: 'App Three' });
      expect(response.status).toBe(403);
      expect(sqlite.prepare('SELECT COUNT(*) AS n FROM projects').get()).toEqual({ n: 2 });
    });

    it('goes away with its project instead of widening', async () => {
      sqlite.exec(`PRAGMA foreign_keys = ON; DELETE FROM projects WHERE id = 'app_one'`);
      expect(sqlite.prepare('SELECT COUNT(*) AS n FROM admin_api_tokens').get()).toEqual({ n: 0 });
      expect((await api.asToken(value, 'GET', '/projects')).status).toBe(401);
    });
  });

  describe('revoking', () => {
    it('stops a token at once', async () => {
      const value = await token('editor');
      expect((await api.asSession('editor', 'DELETE', `/tokens/${tokenRow().id}`)).status).toBe(200);
      expect((await api.asToken(value, 'GET', '/projects')).status).toBe(401);
    });

    it('lets any token end itself, even a read token of one project', async () => {
      const value = await token('editor', { scope: 'read', projectId: 'app_one' });
      expect((await api.asToken(value, 'DELETE', '/tokens/current')).status).toBe(200);
      expect((await api.asToken(value, 'GET', '/whoami')).status).toBe(401);
    });

    it('lets a token that may write end the others of its owner, and no weaker one', async () => {
      const weak = [await token('editor', { scope: 'read' }), await token('editor', { projectId: 'app_one' })];
      const strong = await token('editor');
      const lost = await token('editor', { name: 'lost' });
      const { id } = tokenRow();
      for (const value of weak) expect((await api.asToken(value, 'DELETE', `/tokens/${id}`)).status).toBe(403);
      expect((await api.asToken(strong, 'DELETE', `/tokens/${id}`)).status).toBe(200);
      expect((await api.asToken(lost, 'GET', '/whoami')).status).toBe(401);

      await token('root');
      expect((await api.asToken(strong, 'DELETE', `/tokens/${tokenRow().id}`)).status).toBe(404);
    });

    it('leaves the tokens of others alone, except for a super admin', async () => {
      await token('root');
      const id = tokenRow().id;
      expect((await api.asSession('editor', 'DELETE', `/tokens/${id}`)).status).toBe(404);
      expect(((await (await api.asSession('editor', 'GET', '/tokens')).json()) as any).data).toHaveLength(0);

      await token('editor');
      expect((await api.asSession('root', 'DELETE', `/tokens/${tokenRow().id}`)).status).toBe(200);
    });
  });

  describe('the record', () => {
    it('names the token of every write, allowed or refused, and never the value', async () => {
      const value = await token('editor');
      const id = tokenRow().id;
      await api.asToken(value, 'GET', '/projects');
      await api.asToken(value, 'PUT', '/projects/app_one', { description: 'a private note' });
      await api.asToken(value, 'POST', '/projects', { name: 'App Three' });

      const rows = callRows();
      expect(rows.map(row => [row.event_status, row.data.method, row.data.path, row.data.status])).toEqual([
        ['success', 'PUT', '/api/admin/projects/app_one', 200],
        ['failure', 'POST', '/api/admin/projects', 403],
      ]);
      expect(rows.every(row => row.data.tokenId === id && row.admin_user_id === 'editor')).toBe(true);
      expect(JSON.stringify(rows)).not.toContain(value);
      expect(JSON.stringify(rows)).not.toContain('a private note');
    });

    it('does not undo the action when the record cannot be written', async () => {
      const value = await token('editor');
      const real = auditService.logEvent.bind(auditService);
      vi.spyOn(auditService, 'logEvent').mockImplementation(async (target, data) => {
        if ((data.eventData as any)?.action === 'api_token_call') throw new Error('no room');
        return real(target, data);
      });
      expect((await api.asToken(value, 'PUT', '/projects/app_one', { description: 'x' })).status).toBe(200);
    });
  });
});
