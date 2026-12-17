import type { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../../src/types';
import { projectService } from '../../src/services/project-service';
import { decrypt } from '../../src/utils/crypto';
import { adminApi, insertAdmin } from '../helpers/admin-api';
import { d1, insertProject, migratedDatabase } from '../helpers/sqlite-d1';

const KEY = 'fixture-encryption-key-32-chars!';

describe('what the admin API gives away and to whom', () => {
  let sqlite: DatabaseSync;
  let env: Env;
  const api = adminApi(() => env);
  const json = async (response: Response | Promise<Response>) => (await (await response).json()) as any;
  const project = (id = 'app_one') => sqlite.prepare('SELECT * FROM projects WHERE id = ?').get(id) as any;
  const users = () => sqlite.prepare('SELECT * FROM app_one_users ORDER BY id').all() as any[];

  beforeEach(async () => {
    sqlite = migratedDatabase();
    insertProject(sqlite, 'app_one', 'App One');
    insertProject(sqlite, 'app_two', 'App Two');
    sqlite.exec(`INSERT INTO app_one_users (id, email, password_hash) VALUES ('user-1', 'member@example.com', 'stored-hash')`);
    await insertAdmin(sqlite, 'root', 'super_admin');
    await insertAdmin(sqlite, 'editor', 'admin');
    await insertAdmin(sqlite, 'reader', 'viewer');
    env = { DB: d1(sqlite), ENCRYPTION_KEY: KEY } as unknown as Env;
  });

  afterEach(() => { vi.restoreAllMocks(); sqlite.close(); });

  describe('the JWT secret of a project', () => {
    it('is left out of every project answer', async () => {
      const answers = [
        await json(api.asSession('reader', 'GET', '/projects')),
        await json(api.asSession('reader', 'GET', '/projects/app_one')),
        await json(api.asSession('editor', 'PUT', '/projects/app_one', { description: 'new' })),
        await json(api.asSession('root', 'POST', '/projects', { name: 'App Three' })),
      ];
      for (const answer of answers) {
        expect(answer.success).toBe(true);
        expect(JSON.stringify(answer)).not.toMatch(/jwtSecret|jwt-secret/);
      }
      expect(answers[1].data).toMatchObject({ id: 'app_one', name: 'App One', userTableName: 'app_one_users' });
    });

    it('is revealed to a signed-in admin or super admin, and written down', async () => {
      const path = '/projects/app_one/jwt-secret/reveal';
      expect((await api.asSession('reader', 'POST', path)).status).toBe(403);

      const made = await json(api.asSession('root', 'POST', '/tokens', { name: 'cli', scope: 'write' }));
      expect((await api.asToken(made.data.token, 'POST', path)).status).toBe(403);

      for (const who of ['root', 'editor']) {
        const response = await api.asSession(who, 'POST', path);
        expect(response.headers.get('Cache-Control')).toBe('no-store');
        expect(await json(response)).toEqual({ success: true, data: { jwtSecret: 'app_one-jwt-secret' } });
      }
      const rows = sqlite.prepare(`SELECT * FROM audit_logs WHERE event_data LIKE '%jwt_secret_revealed%'`).all() as any[];
      expect(rows.map(row => row.admin_user_id).sort()).toEqual(['editor', 'root']);
      for (const row of rows) {
        expect(row.project_id).toBe('app_one');
        expect(row.event_data).not.toContain('app_one-jwt-secret');
      }
      expect((await api.asSession('root', 'POST', '/projects/nope/jwt-secret/reveal')).status).toBe(404);
    });

    it('stays out of the audit log when it is rotated', async () => {
      const secret = await projectService.rotateJWTSecret(env, 'app_one', 'root');
      expect(project().jwt_secret).toBe(secret);
      const rows = sqlite.prepare('SELECT event_data FROM audit_logs').all() as any[];
      expect(rows).toHaveLength(1);
      expect(rows[0].event_data).not.toContain(secret);
    });
  });

  describe('updating a project', () => {
    it('changes only the fields meant to be edited', async () => {
      const before = project();
      const response = await api.asSession('editor', 'PUT', '/projects/app_one', {
        description: 'new',
        jwtSecret: 'mine-now',
        userTableName: 'app_two_users',
        id: 'other',
      });
      expect(response.status).toBe(200);
      expect(project()).toMatchObject({
        description: 'new', jwt_secret: before.jwt_secret, user_table_name: before.user_table_name,
      });
    });

    it('takes what the admin UI sends', async () => {
      const response = await api.asSession('editor', 'PUT', '/projects/app_one', {
        name: 'App One', description: '', jwtExpiryMinutes: 60, enabled: true,
        siteUrl: 'https://new.example.com', redirectUrls: ['https://new.example.com/callback'],
      });
      expect(response.status).toBe(200);
      expect(project()).toMatchObject({
        site_url: 'https://new.example.com', redirect_urls: '["https://new.example.com/callback"]',
      });
    });

    it('can still clear the optional fields, and refuses an empty update', async () => {
      const cleared = await api.asSession('editor', 'PUT', '/projects/app_one', { siteUrl: null, redirectUrls: null });
      expect(cleared.status).toBe(200);
      expect(project().site_url).toBeNull();
      expect((await api.asSession('editor', 'PUT', '/projects/app_one', { jwtSecret: 'x' })).status).toBe(400);
    });
  });

  describe('the users of a project', () => {
    it.each([
      ['POST', '/projects/app_one/users'],
      ['PUT', '/projects/app_one/users/user-1'],
      ['DELETE', '/projects/app_one/users/user-1'],
      ['PATCH', '/projects/app_one/users/user-1/status'],
      ['POST', '/projects/app_one/users/user-1/reset-password'],
      ['POST', '/projects/app_one/users/user-1/resend-verification'],
      ['POST', '/projects/app_one/import-supabase/validate'],
      ['POST', '/projects/app_one/import-supabase/preview'],
      ['POST', '/projects/app_one/import-supabase'],
    ])('a viewer is refused %s %s', async (method, path) => {
      const before = users();
      const response = await api.asSession('reader', method, path, { email: 'new@example.com', status: 'suspended' });
      expect(response.status).toBe(403);
      expect(users()).toEqual(before);
    });

    it('a viewer can still read them, and an admin can still change them', async () => {
      expect((await api.asSession('reader', 'GET', '/projects/app_one/users')).status).toBe(200);
      expect((await api.asSession('reader', 'GET', '/projects/app_one/users/user-1')).status).toBe(200);
      const changed = await api.asSession('editor', 'PATCH', '/projects/app_one/users/user-1/status', { status: 'suspended' });
      expect(changed.status).toBe(200);
      expect(users()[0].status).toBe('suspended');
    });

    it('an import needs a super admin', async () => {
      expect((await api.asSession('editor', 'POST', '/projects/app_one/import-supabase', {})).status).toBe(403);
    });

    it('answers a new or changed user without the password hash', async () => {
      const created = await json(api.asSession('editor', 'POST', '/projects/app_one/users', {
        email: 'new@example.com', password: 'Correct-horse-1', displayName: 'New',
      }));
      const updated = await json(api.asSession('editor', 'PUT', '/projects/app_one/users/user-1', { displayName: 'Member' }));
      expect(created.data).toMatchObject({ email: 'new@example.com', displayName: 'New', status: 'active' });
      expect(updated.data).toMatchObject({ id: 'user-1', displayName: 'Member' });
      for (const answer of [created, updated]) {
        expect(answer.data).not.toHaveProperty('passwordHash');
        expect(JSON.stringify(answer)).not.toMatch(/\$2[aby]\$|stored-hash/);
      }
    });
  });

  describe('the OAuth providers', () => {
    const google = { providerName: 'google', clientId: 'client', clientSecret: 'google-secret' };
    const row = () => sqlite.prepare('SELECT * FROM project_oauth_providers').get() as any;

    it('never answer the client secret, only whether there is one', async () => {
      const created = await json(api.asSession('root', 'POST', '/projects/app_one/oauth', google));
      const stored = row().client_secret;
      const listed = await json(api.asSession('editor', 'GET', '/projects/app_one/oauth'));
      const updated = await json(api.asSession('root', 'PUT', `/projects/app_one/oauth/${created.data.id}`, { enabled: false }));
      for (const provider of [created.data, listed.data[0], updated.data]) {
        expect(provider).toMatchObject({ providerName: 'google', clientId: 'client', hasClientSecret: true });
        expect(provider).not.toHaveProperty('clientSecret');
        expect(JSON.stringify(provider)).not.toContain(stored);
      }
      expect(row().client_secret).toBe(stored);
      expect(await decrypt(stored, KEY)).toBe('google-secret');
    });

    it('are changed and removed only through their own project', async () => {
      const { data } = await json(api.asSession('root', 'POST', '/projects/app_one/oauth', google));
      const moved = await api.asSession('root', 'PUT', `/projects/app_two/oauth/${data.id}`, { clientId: 'stolen' });
      expect(moved.status).toBe(404);
      expect((await api.asSession('root', 'DELETE', `/projects/app_two/oauth/${data.id}`)).status).toBe(404);
      await api.asSession('root', 'PUT', `/projects/app_one/oauth/${data.id}`, { projectId: 'app_two', clientId: 'next' });
      expect(row()).toMatchObject({ project_id: 'app_one', client_id: 'next' });
      expect((await api.asSession('root', 'DELETE', `/projects/app_one/oauth/${data.id}`)).status).toBe(200);
      expect(row()).toBeUndefined();
    });

    it('keep extra settings readable after an update', async () => {
      const { data } = await json(api.asSession('root', 'POST', '/projects/app_one/oauth', google));
      const response = await api.asSession('root', 'PUT', `/projects/app_one/oauth/${data.id}`, {
        scopes: ['openid'], additionalConfig: { audiences: ['ios-client'] },
      });
      expect(response.status).toBe(200);
      expect(JSON.parse(row().scopes)).toEqual(['openid']);
      expect(JSON.parse(row().additional_config)).toEqual({ audiences: ['ios-client'] });
    });
  });

  describe('the email providers', () => {
    const sendgrid = {
      name: 'Mail', provider: 'mailgun', type: 'api', fromEmail: 'a@example.com', enabled: true,
      config: { apiKey: 'live-key', domain: 'mg.example.com' },
    };
    const config = () => JSON.parse((sqlite.prepare(`SELECT config FROM email_providers WHERE name LIKE 'Mail%'`).get() as any).config);

    it('mask their secrets and keep the rest readable', async () => {
      const created = await json(api.asSession('root', 'POST', '/email-providers', sendgrid));
      const listed = await json(api.asSession('editor', 'GET', '/email-providers'));
      expect(created.data.config).toEqual({ apiKey: '********', domain: 'mg.example.com' });
      expect(JSON.stringify(listed)).not.toContain('live-key');
      expect(config().apiKey).toBe('live-key');
    });

    it('keep a secret that comes back masked, and take a new one', async () => {
      const { data } = await json(api.asSession('root', 'POST', '/email-providers', sendgrid));
      await api.asSession('root', 'PUT', `/email-providers/${data.id}`, { ...data, name: 'Mail 2' });
      expect(config()).toEqual(sendgrid.config);
      const answer = await json(api.asSession('root', 'PUT', `/email-providers/${data.id}`, {
        config: { apiKey: 'next-key', domain: 'mg.example.com' },
      }));
      expect(config().apiKey).toBe('next-key');
      expect(JSON.stringify(answer)).not.toContain('next-key');
    });

    it('refuse a mask where no secret is stored', async () => {
      const masked = { ...sendgrid, config: { apiKey: '********' } };
      expect((await api.asSession('root', 'POST', '/email-providers', masked)).status).toBe(400);
    });
  });

  it('resets a template only through its own project', async () => {
    const { data } = await json(api.asSession('root', 'PUT', '/projects/app_one/email-templates/welcome', {
      subject: 'Hi', bodyHtml: '<p>Hi</p>',
    }));
    const count = () => (sqlite.prepare('SELECT COUNT(*) AS n FROM email_templates WHERE project_id IS NOT NULL').get() as any).n;
    await api.asSession('root', 'DELETE', `/projects/app_two/email-templates/${data.id}`);
    expect(count()).toBe(1);
    await api.asSession('root', 'DELETE', `/projects/app_one/email-templates/${data.id}`);
    expect(count()).toBe(0);
  });

  it('answers a changed admin without the password hash', async () => {
    const answer = await json(api.asSession('root', 'PUT', '/users/reader', { displayName: 'Reader' }));
    expect(answer.data).toMatchObject({ id: 'reader', displayName: 'Reader', role: 'viewer' });
    expect(answer.data).not.toHaveProperty('passwordHash');
    expect(answer.data).not.toHaveProperty('mfaSecret');
  });
});
