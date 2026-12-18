import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { URL_, cliFixture, type CliFixture } from '../helpers/cli';

describe('authctl login', () => {
  let f: CliFixture;
  let opened: URL | undefined;

  beforeEach(async () => { f = await cliFixture(); opened = undefined; delete f.shell.AUTHCTL_URL; });
  afterEach(() => f.close());

  const config = () => JSON.parse(readFileSync(join(f.home, '.config/authctl/config.json'), 'utf8'));
  const tokenRows = () => f.sqlite.prepare('SELECT name, scope, project_id, revoked_at FROM admin_api_tokens ORDER BY rowid').all() as any[];

  /** What the approval page does once the admin presses Approve. */
  const approve = async (url: string, change: (back: URL) => void = () => {}) => {
    opened = new URL(url);
    const q = opened.searchParams;
    const response = await f.api.asSession('root', 'POST', '/cli/approve', {
      name: q.get('name'), scope: q.get('scope'), challenge: q.get('challenge'),
      expiresInDays: Number(q.get('days')), projectId: q.get('project') ?? undefined,
    });
    const { code } = ((await response.json()) as any).data;
    if (q.get('port')) {
      const back = new URL(`http://127.0.0.1:${q.get('port')}/`);
      back.search = new URLSearchParams({ code, state: q.get('state')! }).toString();
      change(back);
      return { code, page: await fetch(back) };
    }
    return { code, page: undefined };
  };
  const login = (...args: string[]) =>
    f.cli(['login', '--url', URL_, ...args], { open: (url) => { void approve(url); } });

  it('opens the browser, takes the code back on this machine and keeps the token', async () => {
    const result = await login();
    expect(result.err).toContain(`${URL_}/admin/cli?`);
    expect(result.code).toBe(0);
    expect(result.out).toContain('root@example.com');
    expect(opened!.searchParams.get('scope')).toBe('write');

    const { current, envs } = config();
    expect(current).toBe('production');
    expect(envs.production).toEqual({ url: URL_, token: expect.stringMatching(/^aat_/) });
    expect(result.out + result.err).not.toContain(envs.production.token);
    expect(statSync(join(f.home, '.config/authctl/config.json')).mode & 0o777).toBe(0o600);
    expect((await f.cli(['projects', 'list', '--json'])).json).toHaveLength(2);
  });

  it('asks for less when told to', async () => {
    await login('--read-only', '--project', 'app_one', '--days', '7', '--name', 'agent');
    expect(tokenRows()).toEqual([{ name: 'agent', scope: 'read', project_id: 'app_one', revoked_at: null }]);
  });

  it('takes the code by hand on a machine without a browser', async () => {
    let shown = '';
    const result = await f.cli(['login', '--url', URL_, '--no-browser'], {
      interactive: true,
      open: () => { throw new Error('No browser here'); },
      err: (text) => { shown += text; },
      ask: async () => (await approve(/https:\S+/.exec(shown)![0])).code,
    });
    expect(result.code).toBe(0);
    expect(opened!.searchParams.get('port')).toBeNull();
    expect(config().envs.production.token).toMatch(/^aat_/);
  });

  it('ignores an answer that this login did not ask for', async () => {
    let first: Response | undefined;
    const result = await f.cli(['login', '--url', URL_], {
      open: (url) => {
        void (async () => {
          first = (await approve(url, (back) => back.searchParams.set('state', 'somebody-else'))).page;
          await approve(url);
        })();
      },
    });
    expect(first!.status).toBe(400);
    expect(result.code).toBe(0);
  });

  it('stops when the admin cancels in the browser', async () => {
    const result = await f.cli(['login', '--url', URL_], {
      open: (url) => {
        const q = new URL(url).searchParams;
        void fetch(`http://127.0.0.1:${q.get('port')}/?error=denied&state=${q.get('state')}`);
      },
    });
    expect(result.code).toBe(1);
    expect(result.err).toContain('cancelled');
    expect(tokenRows()).toEqual([]);
  });

  it('ends the token it replaces', async () => {
    await login();
    await login();
    expect(tokenRows().map((row) => Boolean(row.revoked_at))).toEqual([true, false]);
  });

  it('ends the token at logout and forgets it', async () => {
    await login();
    expect((await f.cli(['logout'])).code).toBe(0);
    expect(tokenRows()[0].revoked_at).toBeTruthy();
    expect(config().envs).toEqual({});
    const after = await f.cli(['projects', 'list']);
    expect(after.code).toBe(1);
    expect(after.err).toContain('authctl login');
  });

  it('forgets a token that the service no longer takes', async () => {
    await login();
    f.sqlite.exec(`UPDATE admin_api_tokens SET revoked_at = '2026-01-01'`);
    expect((await f.cli(['whoami'])).err).toContain('authctl login');
    expect((await f.cli(['logout'])).code).toBe(0);
    expect(config().envs).toEqual({});
  });

  it('keeps one token for each environment', async () => {
    await login();
    await login('--env', 'dev');
    expect(config().current).toBe('production');
    expect((await f.cli(['envs', 'list', '--json'])).json).toEqual([
      { name: 'dev', url: URL_, current: false },
      { name: 'production', url: URL_, current: true },
    ]);
    expect((await f.cli(['envs', 'use', 'dev'])).code).toBe(0);
    expect(config().current).toBe('dev');
    expect((await f.cli(['envs', 'use', 'nope'])).code).toBe(2);
    expect((await f.cli(['projects', 'list', '--env', 'production'])).code).toBe(0);
    expect((await f.cli(['projects', 'list', '--env', 'nope'])).err).toContain('nope');
  });

  it('works without a login where the environment has the token', async () => {
    f.shell.AUTHCTL_TOKEN = await f.token();
    expect((await f.cli(['whoami'])).err).toContain('AUTHCTL_URL');
    f.shell.AUTHCTL_URL = URL_;
    const who = await f.cli(['whoami', '--json']);
    expect(who.json).toMatchObject({ url: URL_, admin: { role: 'super_admin' }, token: { scope: 'write' } });
  });

  it('sends a token over plain http to this machine only', async () => {
    expect((await f.cli(['login', '--url', 'http://auth.example.com'])).code).toBe(2);
    f.shell.AUTHCTL_TOKEN = 'aat_x';
    f.shell.AUTHCTL_URL = 'http://auth.example.com';
    expect((await f.cli(['projects', 'list'])).code).toBe(2);
    expect(f.calls).toEqual([]);
    f.shell.AUTHCTL_URL = 'http://localhost:8787';
    f.shell.AUTHCTL_TOKEN = await f.token();
    expect((await f.cli(['projects', 'list'])).code).toBe(0);
  });

  it('makes a token for somebody else without keeping it', async () => {
    await login();
    const kept = config().envs.production.token;
    const result = await f.cli(['tokens', 'create', '--name', 'agent', '--project', 'app_one', '--json'], { open: (url) => { void approve(url); } });
    expect(result.json).toMatchObject({ name: 'agent', projectId: 'app_one', token: expect.stringMatching(/^aat_/) });
    expect(config().envs.production.token).toBe(kept);
    const list = await f.cli(['tokens', 'list', '--json']);
    expect(list.json.map((t: any) => t.name)).toContain('agent');
    expect(list.out).not.toContain(result.json.token);
  });

  it('leaves ending another token to the admin in the browser', async () => {
    await login();
    const result = await f.cli(['tokens', 'revoke', 'some-id', '--yes']);
    expect(result.code).toBe(2);
    expect(f.calls.filter((call: any) => JSON.stringify(call).includes('DELETE'))).toEqual([]);
  });
});
