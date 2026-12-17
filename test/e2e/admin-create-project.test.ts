import type { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Env } from '../../src/types';
import { adminApi, insertAdmin } from '../helpers/admin-api';
import { d1, migratedDatabase } from '../helpers/sqlite-d1';

describe('Creating a project in the admin API', () => {
  let sqlite: DatabaseSync;
  let env: Env;
  const api = adminApi(() => env);

  beforeEach(async () => {
    sqlite = migratedDatabase();
    env = { DB: d1(sqlite) } as unknown as Env;
    await insertAdmin(sqlite, 'root', 'super_admin');
  });

  afterEach(() => sqlite.close());

  it('keeps the site URL and the redirect URLs it was given', async () => {
    const urls = { siteUrl: 'https://app.example.com', redirectUrls: ['https://app.example.com/verify', 'https://app.example.com/reset'] };
    const created = await api.asSession('root', 'POST', '/projects', { name: 'my-app', ...urls });
    expect(created.status).toBe(200);
    expect((await created.json() as any).data).toMatchObject(urls);

    const read = await api.asSession('root', 'GET', '/projects/my_app');
    expect((await read.json() as any).data).toMatchObject(urls);
  });

  it('leaves both empty when none is given', async () => {
    await api.asSession('root', 'POST', '/projects', { name: 'bare-app' });
    const read = await api.asSession('root', 'GET', '/projects/bare_app');
    expect((await read.json() as any).data).toMatchObject({ siteUrl: null, redirectUrls: null });
  });
});
