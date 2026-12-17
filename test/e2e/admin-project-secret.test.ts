import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import app from '../../src/index';
import { hashToken } from '../../src/utils/crypto';
import type { Env } from '../../src/types';

/**
 * Who reads the JWT secret of a project in the admin API, over the real routes and a real SQLite
 * database built from the migrations.
 *
 * The secret signs the tokens of the project's users, so whoever reads it can sign in as any of them.
 */

const PROJECT = 'app_one';
const SECRET = 'the-signing-key-of-the-project';
const CSRF = 'fixture-csrf';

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
        async raw() { statement.setReturnArrays(true); return statement.all(...params); },
      };
    },
    async exec(sql: string) { sqlite.exec(sql); },
  };
}

describe('The JWT secret of a project in the admin API', () => {
  let sqlite: DatabaseSync;
  let env: Env;

  const request = (role: string, method: string, path: string, body?: unknown) =>
    app.fetch(
      new Request(`http://localhost/api/admin${path}`, {
        method,
        headers: {
          'Content-Type': 'application/json',
          Cookie: `admin_session=session-${role}; admin_csrf=${CSRF}`,
          'X-CSRF-Token': CSRF,
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
      env
    );

  beforeEach(async () => {
    sqlite = new DatabaseSync(':memory:');
    for (const file of readdirSync('migrations').filter(name => /^\d.*\.sql$/.test(name)).sort()) {
      sqlite.exec(readFileSync(join('migrations', file), 'utf8'));
    }
    sqlite.prepare(
      `INSERT INTO projects (id, name, jwt_secret, user_table_name, redirect_urls)
       VALUES (?, 'App One', ?, 'app_one_users', '["https://app.example.com/callback"]')`
    ).run(PROJECT, SECRET);
    for (const role of ['super_admin', 'admin', 'viewer']) {
      sqlite.prepare(
        `INSERT INTO admin_users (id, email, password_hash, display_name, role) VALUES (?, ?, 'unused', ?, ?)`
      ).run(role, `${role}@example.com`, role, role);
      sqlite.prepare(
        `INSERT INTO admin_sessions (admin_user_id, session_token_hash, expires_at) VALUES (?, ?, ?)`
      ).run(role, await hashToken(`session-${role}`), new Date(Date.now() + 3600000).toISOString());
    }
    env = { DB: d1(sqlite) } as unknown as Env;
  });

  afterEach(() => sqlite.close());

  it('is absent from the project list of a viewer', async () => {
    const response = await request('viewer', 'GET', '/projects');
    const text = await response.text();

    expect(response.status).toBe(200);
    expect(text).not.toContain(SECRET);
    const body = JSON.parse(text);
    expect(body.total).toBe(1);
    expect(body.data[0]).not.toHaveProperty('jwtSecret');
    expect(body.data[0]).toMatchObject({
      id: PROJECT,
      name: 'App One',
      userTableName: 'app_one_users',
      redirectUrls: ['https://app.example.com/callback'],
    });
  });

  it('is absent from a single project read by a viewer', async () => {
    const response = await request('viewer', 'GET', `/projects/${PROJECT}`);
    const text = await response.text();

    expect(response.status).toBe(200);
    expect(text).not.toContain(SECRET);
    const body = JSON.parse(text);
    expect(body.data).not.toHaveProperty('jwtSecret');
    expect(body.data).toMatchObject({ id: PROJECT, name: 'App One', jwtAlgorithm: 'HS256' });
  });

  it.each(['super_admin', 'admin'])('is revealed to a %s on request, and left out of the project answers', async (role) => {
    const list = await (await request(role, 'GET', '/projects')).json() as any;
    const single = await (await request(role, 'GET', `/projects/${PROJECT}`)).json() as any;
    const revealed = await (await request(role, 'POST', `/projects/${PROJECT}/jwt-secret/reveal`)).json() as any;

    expect(list.data[0]).not.toHaveProperty('jwtSecret');
    expect(single.data).not.toHaveProperty('jwtSecret');
    expect(revealed.data.jwtSecret).toBe(SECRET);
  });

  it('is not revealed to a viewer', async () => {
    const response = await request('viewer', 'POST', `/projects/${PROJECT}/jwt-secret/reveal`);
    expect(response.status).toBe(403);
    expect(await response.text()).not.toContain(SECRET);
  });

  it('is revealed to the super admin who creates a project', async () => {
    const created = await (await request('super_admin', 'POST', '/projects', { name: 'app-two' })).json() as any;
    const revealed = await (
      await request('super_admin', 'POST', `/projects/${created.data.id}/jwt-secret/reveal`)
    ).json() as any;
    const row = sqlite.prepare(`SELECT jwt_secret FROM projects WHERE name = 'app-two'`).get() as any;

    expect(created.data).not.toHaveProperty('jwtSecret');
    expect(revealed.data.jwtSecret).toBe(row.jwt_secret);
  });

  it('stays out of reach of a viewer who tries to create or update a project', async () => {
    for (const [method, path] of [['POST', '/projects'], ['PUT', `/projects/${PROJECT}`]]) {
      const response = await request('viewer', method, path, { name: 'app-two' });
      expect(response.status).toBe(403);
      expect(await response.text()).not.toContain(SECRET);
    }
  });

  it('answers 404 to a viewer who reads a project that does not exist', async () => {
    expect((await request('viewer', 'GET', '/projects/nope')).status).toBe(404);
  });
});
