import type { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import app from '../../src/index';
import type { Env } from '../../src/types';
import { INITIAL_SCHEMA } from '../../src/utils/setup';
import { adminApi, insertAdmin } from '../helpers/admin-api';
import { d1, insertProject, migratedDatabase } from '../helpers/sqlite-d1';

/** The web addresses of one project, next to the ones that the Worker has for every project. */
describe('The web origins of a project', () => {
  let sqlite: DatabaseSync;
  let env: Env;
  const api = adminApi(() => env);

  const preflight = async (project: string, origin: string, path = `/api/auth/${project}/login`) => {
    const response = await app.fetch(new Request(`https://auth.example.com${path}`, {
      method: 'OPTIONS', headers: { Origin: origin, 'Access-Control-Request-Method': 'POST' },
    }), env);
    return response.headers.get('Access-Control-Allow-Origin');
  };
  const save = async (project: string, webOrigins: unknown) => {
    const response = await api.asSession('root', 'PUT', `/projects/${project}`, { webOrigins });
    return { status: response.status, body: (await response.json()) as any };
  };

  beforeEach(async () => {
    sqlite = migratedDatabase();
    env = { DB: d1(sqlite), CLIENT_ORIGINS: 'https://everywhere.example.com' } as unknown as Env;
    await insertAdmin(sqlite, 'root', 'super_admin');
    insertProject(sqlite, 'app_one', 'app-one');
    insertProject(sqlite, 'app_two', 'app-two');
  });
  afterEach(() => sqlite.close());

  it('lets the address of a project call that project and no other', async () => {
    expect(await preflight('app_one', 'https://one.example.com')).toBeNull();
    expect((await save('app_one', ['https://one.example.com', 'http://localhost:3000'])).status).toBe(200);

    expect(await preflight('app_one', 'https://one.example.com')).toBe('https://one.example.com');
    expect(await preflight('app_one', 'http://localhost:3000')).toBe('http://localhost:3000');
    expect(await preflight('app_two', 'https://one.example.com')).toBeNull();
  });

  it('opens neither the admin API nor the MCP server to it', async () => {
    await save('app_one', ['https://one.example.com']);
    expect(await preflight('', 'https://one.example.com', '/api/admin/projects/app_one')).toBeNull();
    expect(await preflight('', 'https://one.example.com', '/api/admin/app_one')).toBeNull();
    expect(await preflight('', 'https://one.example.com', '/mcp')).toBeNull();
  });

  it('takes only the whole address', async () => {
    await save('app_one', ['https://one.example.com']);
    for (const other of ['http://one.example.com', 'https://one.example.com.evil.example', 'https://one.example.com:8443', 'null']) {
      expect(await preflight('app_one', other), other).toBeNull();
    }
  });

  it('keeps the addresses of the Worker for every project', async () => {
    await save('app_one', ['https://one.example.com']);
    expect(await preflight('app_one', 'https://everywhere.example.com')).toBe('https://everywhere.example.com');
    expect(await preflight('app_two', 'https://everywhere.example.com')).toBe('https://everywhere.example.com');
  });

  it('answers the real request with the header too', async () => {
    await save('app_one', ['https://one.example.com']);
    const response = await app.fetch(new Request('https://auth.example.com/api/auth/app_one/me', {
      headers: { Origin: 'https://one.example.com' },
    }), env);
    expect(response.status).toBe(401);
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe('https://one.example.com');
    expect(response.headers.get('Vary')).toContain('Origin');
  });

  it('refuses the address when the database cannot answer, and still serves the request', async () => {
    env = { ...env, DB: { prepare() { throw new Error('down'); } } } as unknown as Env;
    expect(await preflight('app_one', 'https://one.example.com')).toBeNull();
  });

  it('shows them as a list, and null clears them', async () => {
    const { body } = await save('app_one', ['https://one.example.com']);
    expect(body.data.webOrigins).toEqual(['https://one.example.com']);
    const read = async () => ((await (await api.asSession('root', 'GET', '/projects/app_one')).json()) as any).data.webOrigins;
    const listed = ((await (await api.asSession('root', 'GET', '/projects')).json()) as any).data;
    expect(await read()).toEqual(['https://one.example.com']);
    expect(listed.map((p: any) => p.webOrigins)).toEqual([['https://one.example.com'], null]);
    await save('app_one', null);
    expect(await read()).toBeNull();
    expect(await preflight('app_one', 'https://one.example.com')).toBeNull();
  });

  it('takes them when a project is created', async () => {
    const response = await api.asSession('root', 'POST', '/projects', { name: 'app-three', webOrigins: ['https://three.example.com'] });
    const { data } = (await response.json()) as any;
    expect(data.webOrigins).toEqual(['https://three.example.com']);
    expect(await preflight(data.id, 'https://three.example.com')).toBe('https://three.example.com');
  });

  it.each([
    'https://one.example.com/', 'https://one.example.com/app', 'one.example.com', '*', 'https://*.example.com',
    'http://one.example.com', 'myapp://callback', 'https://user:pass@one.example.com', 'null', '',
  ])('refuses %j', async (origin) => {
    expect((await save('app_one', [origin])).status).toBe(400);
  });

  it('is in the schema of a fresh database too', () => {
    expect(INITIAL_SCHEMA).toMatch(/CREATE TABLE IF NOT EXISTS projects \([^;]*web_origins/);
  });
});
