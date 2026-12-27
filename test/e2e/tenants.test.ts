import type { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import app from '../../src/index';
import type { Env } from '../../src/types';
import { adminApi, insertAdmin } from '../helpers/admin-api';
import { d1, insertProject, migratedDatabase } from '../helpers/sqlite-d1';
import { hashToken } from '../../src/utils/crypto';

const json = async (response: Response) => (await response.json()) as any;

/** Routes that anybody may call, because they are how an admin gets in. */
const OPEN = [
  '/api/admin/login-options', '/api/admin/google/start', '/api/admin/google/callback', '/api/admin/login',
  '/api/admin/bootstrap', '/api/admin/bootstrap/complete', '/api/admin/cli/token',
];

describe('tenants', () => {
  let sqlite: DatabaseSync;
  let env: Env;
  const api = adminApi(() => env);

  const tokenOf = async (admin: string, projectId?: string) =>
    (await json(await api.asSession(admin, 'POST', '/tokens', { name: 'cli', scope: 'write', projectId }))).data.token as string;
  const ids = async (response: Response) => (await json(response)).data.map((each: any) => each.id).sort();

  beforeEach(async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    sqlite = migratedDatabase();
    sqlite.exec(`INSERT INTO tenants (id, name, max_projects) VALUES ('acme', 'Acme', 2), ('globex', 'Globex', 2)`);
    for (const id of ['ours', 'acme_app', 'globex_app']) insertProject(sqlite, id, id);
    sqlite.exec(`UPDATE projects SET tenant_id = 'acme' WHERE id = 'acme_app'`);
    sqlite.exec(`UPDATE projects SET tenant_id = 'globex' WHERE id = 'globex_app'`);
    await insertAdmin(sqlite, 'root', 'super_admin');
    await insertAdmin(sqlite, 'staff', 'admin');
    await insertAdmin(sqlite, 'ann', 'admin');
    await insertAdmin(sqlite, 'vic', 'viewer');
    await insertAdmin(sqlite, 'gus', 'admin');
    sqlite.exec(`UPDATE admin_users SET tenant_id = 'acme' WHERE id IN ('ann', 'vic')`);
    sqlite.exec(`UPDATE admin_users SET tenant_id = 'globex' WHERE id = 'gus'`);
    for (const id of ['acme_app', 'globex_app']) {
      sqlite.prepare(`INSERT INTO ${id}_users (id, email) VALUES ('member', ?)`).run(`member@${id}.example`);
      sqlite.prepare(`INSERT INTO audit_logs (project_id, event_type) VALUES (?, 'user_login')`).run(id);
    }
    env = { DB: d1(sqlite), ENCRYPTION_KEY: 'fixture-encryption-key-32-chars!' } as unknown as Env;
  });
  afterEach(() => { vi.restoreAllMocks(); sqlite.close(); });

  describe('what an admin of a tenant reaches', () => {
    it('is their own projects, in the browser and with a token', async () => {
      expect(await ids(await api.asSession('ann', 'GET', '/projects'))).toEqual(['acme_app']);
      expect(await ids(await api.asToken(await tokenOf('ann'), 'GET', '/projects'))).toEqual(['acme_app']);
      expect(await ids(await api.asSession('vic', 'GET', '/projects'))).toEqual(['acme_app']);
      expect((await api.asSession('ann', 'GET', '/projects/acme_app/users')).status).toBe(200);
    });

    it('leaves the admins of the service with every project', async () => {
      expect(await ids(await api.asSession('root', 'GET', '/projects'))).toHaveLength(3);
      expect(await ids(await api.asSession('staff', 'GET', '/projects'))).toHaveLength(3);
    });

    it('is no route at all of another project, whichever it is', async () => {
      const routes = app.routes.filter(({ method, path }) =>
        method !== 'ALL' && /^\/api\/admin\/projects\/:/.test(path));
      const seen = new Set(routes.map(({ method, path }) => `${method} ${path}`));
      expect(seen.size).toBeGreaterThan(20);
      const token = await tokenOf('ann');
      const before = JSON.stringify(sqlite.prepare('SELECT * FROM projects').all());
      for (const route of seen) {
        const [method, path] = route.split(' ');
        for (const other of ['globex_app', 'ours', 'nobodys']) {
          const target = path.replace('/api/admin', '').replace(/:(id|projectId)(?=\/|$)/, other).replace(/:\w+/g, 'member');
          const body = method === 'GET' ? undefined : { name: 'Taken Over', status: 'suspended' };
          const answers = [await api.asSession('ann', method, target, body), await api.asToken(token, method, target, body)];
          // The same answer for a project of somebody else and for one that is not there.
          for (const answer of answers) expect(answer.status, `${route} on ${other}`).toBe(404);
        }
      }
      expect(JSON.stringify(sqlite.prepare('SELECT * FROM projects').all())).toBe(before);
      expect((sqlite.prepare('SELECT email FROM globex_app_users').get() as any).email).toBe('member@globex_app.example');
    });

    it('is none of the routes about the whole service, also those that come later', async () => {
      const mine = new Set([
        'GET /api/admin/whoami', 'POST /api/admin/logout', 'GET /api/admin/projects', 'POST /api/admin/projects',
        'GET /api/admin/audit-logs', 'GET /api/admin/tokens', 'POST /api/admin/tokens', 'DELETE /api/admin/tokens/current',
        'DELETE /api/admin/tokens/:id', 'POST /api/admin/cli/approve',
      ]);
      const routes = new Set(app.routes
        .filter(({ method, path }) => method !== 'ALL' && path.startsWith('/api/admin/') && !path.startsWith('/api/admin/projects/:') && !OPEN.includes(path))
        .map(({ method, path }) => `${method} ${path}`));
      const refused = [...routes].filter((route) => !mine.has(route));
      expect(refused.length).toBeGreaterThan(10);
      for (const route of refused) {
        const [method, path] = route.split(' ');
        const target = path.replace('/api/admin', '').replace(/:\w+/g, 'x');
        expect((await api.asSession('ann', method, target, method === 'GET' ? undefined : {})).status, route).toBe(403);
      }
    });

    it('is the audit log of their own projects only, whatever they ask for', async () => {
      const logs = async (query: string) => (await json(await api.asSession('ann', 'GET', `/audit-logs${query}`))).data;
      expect((await logs('')).map((each: any) => each.projectId)).toEqual(['acme_app']);
      expect(await logs('?projectId=globex_app')).toEqual([]);
      expect(await logs('?projectId=acme_app')).toHaveLength(1);
    });
  });

  describe('what an admin of a tenant may do', () => {
    it('is everything on their own project, providers and emails included', async () => {
      const provider = { providerName: 'google', clientId: 'id', clientSecret: 'secret' };
      expect((await api.asSession('ann', 'POST', '/projects/acme_app/oauth', provider)).status).toBe(200);
      const template = { subject: 'Hi', bodyHtml: '<p>Hi</p>' };
      expect((await api.asSession('ann', 'PUT', '/projects/acme_app/email-templates/welcome', template)).status).toBe(200);
      expect((await api.asSession('ann', 'PUT', '/projects/acme_app', { description: 'Ours' })).status).toBe(200);
    });

    it('does not extend to a viewer, who only reads', async () => {
      expect((await api.asSession('vic', 'POST', '/projects', { name: 'Vics App' })).status).toBe(403);
      expect((await api.asSession('vic', 'PUT', '/projects/acme_app', { description: 'x' })).status).toBe(403);
      expect((await api.asSession('vic', 'POST', '/projects/acme_app/oauth', {})).status).toBe(403);
    });

    it('includes new projects, up to the limit, and always in their own tenant', async () => {
      const made = await api.asSession('ann', 'POST', '/projects', { name: 'Second App', tenantId: 'globex' });
      expect(made.status).toBe(403);
      const second = await json(await api.asSession('ann', 'POST', '/projects', { name: 'Second App' }));
      expect(second.data.tenantId).toBe('acme');
      const third = await api.asSession('ann', 'POST', '/projects', { name: 'Third App' });
      expect(third.status).toBe(403);
      expect((await json(third)).error).toContain('2 projects');
    });

    it('includes tokens, but not for the project of somebody else', async () => {
      expect((await api.asSession('ann', 'POST', '/tokens', { name: 'a', scope: 'read', projectId: 'globex_app' })).status).toBe(404);
      expect((await api.asSession('ann', 'POST', '/tokens', { name: 'a', scope: 'read', projectId: 'acme_app' })).status).toBe(201);
      const approve = { name: 'a', scope: 'read', projectId: 'globex_app', challenge: 'a'.repeat(43) };
      expect((await api.asSession('ann', 'POST', '/cli/approve', approve)).status).toBe(404);
      await tokenOf('gus');
      await tokenOf('root');
      const seen = (await json(await api.asSession('ann', 'GET', '/tokens'))).data;
      expect(seen.every((each: any) => each.adminUserId === 'ann')).toBe(true);
    });

    it('cannot end the token of somebody else', async () => {
      await tokenOf('gus');
      const { id } = sqlite.prepare(`SELECT id FROM admin_api_tokens WHERE admin_user_id = 'gus'`).get() as any;
      expect((await api.asSession('ann', 'DELETE', `/tokens/${id}`)).status).toBe(404);
    });

    it('is told who they are', async () => {
      const { data } = await json(await api.asSession('ann', 'GET', '/whoami'));
      expect(data.admin).toMatchObject({ role: 'admin', tenant: { id: 'acme', name: 'Acme', maxProjects: 2 } });
      expect((await json(await api.asSession('root', 'GET', '/whoami'))).data.admin.tenant).toBeNull();
    });
  });

  describe('running them', () => {
    it('makes a tenant with an id from its name, and lists what it has', async () => {
      const made = await api.asSession('root', 'POST', '/tenants', { name: 'Initech Ltd' });
      expect(made.status).toBe(201);
      expect((await json(made)).data).toMatchObject({ id: 'initech_ltd', name: 'Initech Ltd', enabled: true, maxProjects: 3 });
      const { data } = await json(await api.asSession('root', 'GET', '/tenants'));
      expect(data.find((each: any) => each.id === 'acme')).toMatchObject({ projects: 1, admins: 2 });
      expect(data.find((each: any) => each.id === 'initech_ltd')).toMatchObject({ projects: 0, admins: 0 });
      expect((await api.asSession('root', 'POST', '/tenants', { name: 'initech ltd' })).status).toBe(409);
      expect((await api.asSession('root', 'POST', '/tenants', { name: '' })).status).toBe(400);
    });

    it('is for a super admin of the service, in the browser', async () => {
      expect((await api.asSession('staff', 'GET', '/tenants')).status).toBe(403);
      expect((await api.asSession('staff', 'POST', '/tenants', { name: 'New One' })).status).toBe(403);
      expect((await api.asToken(await tokenOf('root'), 'POST', '/tenants', { name: 'New One' })).status).toBe(403);
    });

    it('shuts the admins of a tenant out when it is switched off, tokens too, and lets them back in', async () => {
      const token = await tokenOf('ann');
      expect((await api.asSession('root', 'PUT', '/tenants/acme', { enabled: false })).status).toBe(200);
      expect((await api.asSession('ann', 'GET', '/projects')).status).toBe(401);
      expect((await api.asToken(token, 'GET', '/projects')).status).toBe(401);
      expect((await api.asSession('gus', 'GET', '/projects')).status).toBe(200);
      await api.asSession('root', 'PUT', '/tenants/acme', { enabled: true, maxProjects: 5 });
      expect((await api.asToken(token, 'GET', '/projects')).status).toBe(200);
      expect((await api.asSession('root', 'PUT', '/tenants/nope', { enabled: false })).status).toBe(404);
      expect((await api.asSession('root', 'PUT', '/tenants/acme', {})).status).toBe(400);
    });

    it('adds an admin to a tenant, who can never be a super admin', async () => {
      const add = (body: object) => api.asSession('root', 'POST', '/users', { displayName: 'Bo', password: 'long-enough-password', ...body });
      expect((await add({ email: 'bo@example.com', role: 'super_admin', tenantId: 'acme' })).status).toBe(400);
      expect((await add({ email: 'bo@example.com', tenantId: 'nope' })).status).toBe(404);
      const made = await json(await add({ email: 'bo@example.com', tenantId: 'acme' }));
      expect(made.data).toMatchObject({ role: 'admin', tenantId: 'acme' });
      expect((await api.asSession('root', 'PUT', `/users/${made.data.id}`, { role: 'super_admin' })).status).toBe(400);
      expect((await api.asSession('root', 'PUT', `/users/${made.data.id}`, { role: 'viewer' })).status).toBe(200);
      const listed = (await json(await api.asSession('root', 'GET', '/users'))).data;
      expect(listed.find((each: any) => each.id === made.data.id).tenantId).toBe('acme');
    });

    it('lets the service make a project for a tenant, past the limit too', async () => {
      const made = await json(await api.asSession('root', 'POST', '/projects', { name: 'For Acme', tenantId: 'acme' }));
      expect(made.data.tenantId).toBe('acme');
      expect(await ids(await api.asSession('ann', 'GET', '/projects'))).toEqual(['acme_app', 'for_acme']);
      expect((await api.asSession('root', 'POST', '/projects', { name: 'For Nobody', tenantId: 'nope' })).status).toBe(404);
      expect((await json(await api.asSession('root', 'POST', '/projects', { name: 'For Us' }))).data.tenantId).toBeNull();
    });
  });

  it('says that a project name is taken, also when only the id is the same', async () => {
    expect((await api.asSession('gus', 'POST', '/projects', { name: 'Acme App' })).status).toBe(409);
    expect((await api.asSession('gus', 'POST', '/projects', { name: 'acme_app', environment: 'staging' })).status).toBe(409);
  });

  it('keeps a token whose hash is known out when its owner belongs to a tenant that is gone', async () => {
    sqlite.exec('PRAGMA foreign_keys = OFF');
    sqlite.exec(`UPDATE admin_users SET tenant_id = 'gone' WHERE id = 'gus'`);
    sqlite.prepare(`INSERT INTO admin_api_tokens (id, admin_user_id, name, token_hash, scope, expires_at, created_at) VALUES ('t', 'gus', 't', ?, 'write', '2999-01-01T00:00:00Z', '2026-01-01T00:00:00Z')`)
      .run(await hashToken('aat_known'));
    expect((await api.asToken('aat_known', 'GET', '/projects')).status).toBe(401);
  });
});
