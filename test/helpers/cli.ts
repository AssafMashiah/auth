import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { Io } from '../../cli/src/io.ts';
import { run } from '../../cli/src/run.ts';
import app from '../../src/index';
import type { Env } from '../../src/types';
import { adminApi, insertAdmin, type Role } from './admin-api';
import { d1, insertProject, migratedDatabase } from './sqlite-d1';

export const URL_ = 'https://auth.example.com';

export interface CliResult { code: number; out: string; err: string; json: any }

/** The CLI in front of the whole service: every request it makes runs the real routes. */
export async function cliFixture() {
  const sqlite: DatabaseSync = migratedDatabase();
  const env = {
    DB: d1(sqlite),
    ENCRYPTION_KEY: 'fixture-encryption-key-32-chars!',
    CLIENT_ORIGINS: 'https://app.example.com',
  } as unknown as Env;
  const api = adminApi(() => env);
  insertProject(sqlite, 'app_one', 'app-one');
  insertProject(sqlite, 'app_two', 'app-two');
  await insertAdmin(sqlite, 'root', 'super_admin');

  const home = mkdtempSync(join(tmpdir(), 'authctl-'));
  /** The folder of the app that the commands run in. */
  const app_ = join(home, 'code', 'my-app');
  mkdirSync(app_, { recursive: true });
  const calls: string[] = [];
  const shell: Record<string, string | undefined> = { AUTHCTL_URL: URL_ };

  /** A token made the way an admin makes one. */
  const token = async (admin = 'root', body: object = {}) =>
    ((await (await api.asSession(admin, 'POST', '/tokens', { name: 'test', scope: 'write', ...body })).json()) as any)
      .data.token as string;

  const cli = async (args: string[], options: Partial<Io> & { input?: string } = {}): Promise<CliResult> => {
    let out = '';
    let err = '';
    const code = await run(args, {
      env: shell,
      home,
      cwd: app_,
      interactive: false,
      out: (text) => { out += text; },
      err: (text) => { err += text; },
      stdin: async () => options.input ?? '',
      ask: async () => { throw new Error('Nobody is there to answer'); },
      open: () => {},
      sleep: async () => { throw new Error('Nothing here waits'); },
      fetch: async (url, init) => {
        const request = new Request(url as string, init);
        calls.push(`${request.method} ${new URL(request.url).pathname}`);
        return app.fetch(request, env);
      },
      ...options,
    });
    let json: any;
    try { json = JSON.parse(out); } catch { /* Not every answer is JSON. */ }
    return { code, out, err, json };
  };

  return {
    sqlite, env, api, home, app: app_, shell, calls, token, cli,
    admin: (id: string, role: Role) => insertAdmin(sqlite, id, role),
    close: () => { sqlite.close(); rmSync(home, { recursive: true, force: true }); },
  };
}

export type CliFixture = Awaited<ReturnType<typeof cliFixture>>;
