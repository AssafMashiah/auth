import type { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Env } from '../../src/types';
import { adminApi, insertAdmin } from '../helpers/admin-api';
import { d1, insertProject, migratedDatabase } from '../helpers/sqlite-d1';

/** An admin sends a template to themselves, to see that emails go out and how they look. */
describe('POST /api/admin/projects/:projectId/email-templates/:type/test', () => {
  let sqlite: DatabaseSync;
  let env: Env;
  let sent: any[];
  const api = adminApi(() => env);
  const send = (type: string, admin = 'root', body: object = {}, project = 'app_one') =>
    api.asSession(admin, 'POST', `/projects/${project}/email-templates/${type}/test`, body);

  beforeEach(async () => {
    sqlite = migratedDatabase();
    sent = [];
    env = {
      DB: d1(sqlite),
      EMAIL_FROM: 'auth@example.com',
      EMAIL: { send: async (message: any) => { sent.push(message); return { messageId: '1' }; } },
    } as unknown as Env;
    await insertAdmin(sqlite, 'root', 'super_admin');
    await insertAdmin(sqlite, 'helper', 'admin');
    await insertAdmin(sqlite, 'guest', 'viewer');
    insertProject(sqlite, 'app_one', 'app-one');
  });
  afterEach(() => sqlite.close());

  it('sends it to the admin who asks, and says where it went', async () => {
    const response = await send('password_reset', 'helper');
    expect(response.status).toBe(200);
    expect(((await response.json()) as any).data).toEqual({ to: 'helper@example.com', type: 'password_reset' });
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe('helper@example.com');
  });

  it('never sends it to an address from the request', async () => {
    await send('welcome', 'root', { to: 'stranger@example.com', email: 'stranger@example.com' });
    expect(sent.map((message) => message.to)).toEqual(['root@example.com']);
  });

  it('fills in every placeholder that the templates use', async () => {
    const types = (sqlite.prepare('SELECT type FROM email_templates WHERE project_id IS NULL').all() as any[]).map((t) => t.type);
    expect(types.length).toBeGreaterThan(5);
    for (const type of types) {
      sent.length = 0;
      expect((await send(type)).status, type).toBe(200);
      expect(JSON.stringify(sent[0]), type).not.toContain('{{');
    }
  });

  it('uses the version of the project, and links that lead nowhere dangerous', async () => {
    sqlite.prepare("INSERT INTO email_templates (id, project_id, type, subject, body_html) VALUES ('own', 'app_one', 'welcome', 'Hi from {{project_name}}', '<a href=\"{{action_url}}\">Go</a>')").run();
    await send('welcome');
    expect(sent[0].subject).toBe('Hi from app-one');
    expect(sent[0].html).toContain('https://app.example.com/?test-email');
  });

  it('says why when the email provider refuses', async () => {
    (env as any).EMAIL = { send: async () => { throw new Error('sender not verified'); } };
    const response = await send('welcome');
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(((await response.json()) as any).error).toContain('sender not verified');
  });

  it('refuses an unknown type, an unknown project and a viewer', async () => {
    expect((await send('nope')).status).toBe(400);
    expect((await send('welcome', 'root', {}, 'nope')).status).toBe(404);
    expect((await send('welcome', 'guest')).status).toBe(403);
    expect(sent).toEqual([]);
  });
});
