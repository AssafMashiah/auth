import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { URL_, cliFixture, type CliFixture } from '../helpers/cli';

describe('authctl setup', () => {
  let f: CliFixture;
  beforeEach(async () => { f = await cliFixture(); f.shell.AUTHCTL_TOKEN = await f.token(); });
  afterEach(() => f.close());

  const app = (dependencies: object, more: object = {}) => writeFileSync(join(f.app, 'package.json'), JSON.stringify({ name: 'my-app', dependencies, ...more }));
  const read = (name: string) => readFileSync(join(f.app, name), 'utf8');
  const setup = (args: string[] = [], options: Parameters<CliFixture['cli']>[1] = {}) => f.cli(['setup', ...args], options);
  const project = async (id = 'my_app') => (await f.cli(['projects', 'get', id, '--json'])).json;
  const writes = () => f.calls.filter((call) => !/^(GET|OPTIONS) /.test(call) && !call.endsWith('/mcp'));

  it('takes a Next.js app from nothing to a project, with flags alone', async () => {
    app({ next: '16' });
    const result = await setup(['--name', 'my-app', '--site-url', 'https://my.app', '--provider', 'google', '--client-id', 'gid', '--client-secret-stdin', '--json'], { input: 'hush' });
    expect(result.err).toBe('');
    expect(result.code).toBe(0);
    expect(result.json).toMatchObject({ project: 'my_app', framework: 'next', url: URL_ });

    expect(await project()).toMatchObject({
      siteUrl: 'https://my.app',
      redirectUrls: ['https://my.app/auth/callback', 'http://localhost:3000/auth/callback'],
      webOrigins: ['https://my.app', 'http://localhost:3000'],
    });
    expect((await f.cli(['providers', 'list', '--project', 'my_app', '--json'])).json).toMatchObject([{ providerName: 'google', clientId: 'gid', enabled: true }]);
    expect(JSON.parse(read('authctl.json'))).toEqual({ url: URL_, project: 'my_app' });
    expect(read('.env.local')).toBe(`NEXT_PUBLIC_AUTH_URL=${URL_}\nNEXT_PUBLIC_AUTH_PROJECT_ID=my_app\n`);
    expect(JSON.parse(read('.mcp.json')).mcpServers.auth.url).toBe(`${URL_}/mcp`);

    const everything = result.out + readdirSync(f.app).map((name) => read(name)).join();
    expect(everything).not.toContain('hush');
    expect(everything).not.toContain(f.shell.AUTHCTL_TOKEN);
  });

  it('lets an admin of a tenant make a project with a provider, in their tenant', async () => {
    await f.admin('ann', 'admin');
    f.sqlite.exec(`INSERT INTO tenants (id, name) VALUES ('acme', 'Acme'); UPDATE admin_users SET tenant_id = 'acme' WHERE id = 'ann'`);
    f.shell.AUTHCTL_TOKEN = await f.token('ann');
    app({ next: '16' });
    const result = await setup(['--name', 'my-app', '--site-url', 'https://my.app', '--provider', 'google', '--client-id', 'gid', '--client-secret-stdin', '--json'], { input: 'hush' });
    expect(result.err).toBe('');
    expect(await project()).toMatchObject({ tenantId: 'acme', siteUrl: 'https://my.app' });
    expect((await f.cli(['whoami'])).out).toContain('Acme');
  });

  it('changes nothing the second time', async () => {
    app({ next: '16' });
    await setup(['--name', 'my-app', '--site-url', 'https://my.app']);
    const before = readdirSync(f.app).map((name) => read(name));
    f.calls.length = 0;
    for (const args of [[], ['--name', 'my-app', '--site-url', 'https://my.app']]) {
      const again = await setup([...args, '--json']);
      expect(again.code).toBe(0);
      expect(again.json.changes).toEqual([]);
    }
    expect(writes()).toEqual([]);
    expect(readdirSync(f.app).map((name) => read(name))).toEqual(before);
  });

  it('adds what is missing to a project that exists, and keeps the rest', async () => {
    app({ vite: '8', react: '19' });
    await f.cli(['projects', 'update', 'app_one', '--redirect-url', 'https://app.example.com/own-callback']);
    writeFileSync(join(f.app, '.env.local'), 'SECRET=mine');
    const result = await setup(['--project', 'app_one', '--json']);
    expect(result.code).toBe(0);
    // The Worker already lets app.example.com in, so only the local address is new.
    expect(await project('app_one')).toMatchObject({
      siteUrl: 'https://app.example.com',
      redirectUrls: ['https://app.example.com/own-callback', 'http://localhost:5173/auth/callback'],
      webOrigins: ['http://localhost:5173'],
    });
    expect(read('.env.local')).toBe(`SECRET=mine\nVITE_AUTH_URL=${URL_}\nVITE_AUTH_PROJECT_ID=app_one\n`);
  });

  it.each([
    ['next', { next: '1', react: '1' }, '.env.local', 'NEXT_PUBLIC_'],
    ['vite', { vite: '1', react: '1' }, '.env.local', 'VITE_'],
    ['expo', { expo: '1', react: '1' }, '.env.local', 'EXPO_PUBLIC_'],
    ['hono', { hono: '1' }, '.env', ''],
    ['node', {}, '.env', ''],
  ])('recognises %s', async (framework, dependencies, file, prefix) => {
    app(dependencies);
    const result = await setup(['--name', 'my-app', '--json']);
    expect(result.json.framework).toBe(framework);
    expect(read(file)).toContain(`${prefix}AUTH_PROJECT_ID=my_app`);
  });

  it('gives a native app its own address and no web origin', async () => {
    app({ expo: '1' });
    writeFileSync(join(f.app, 'app.json'), JSON.stringify({ expo: { scheme: 'myapp' } }));
    await setup(['--name', 'my-app']);
    expect(await project()).toMatchObject({ redirectUrls: ['myapp://auth/callback'], webOrigins: null });
  });

  it('shows the plan with --dry-run and does nothing', async () => {
    app({ next: '16' });
    f.calls.length = 0;
    const result = await setup(['--name', 'my-app', '--dry-run', '--json']);
    expect(result.json.dryRun).toBe(true);
    expect(result.json.changes.join('\n')).toMatch(/project my-app[\s\S]*authctl\.json[\s\S]*\.env\.local[\s\S]*\.mcp\.json/);
    expect(writes()).toEqual([]);
    expect(readdirSync(f.app)).toEqual(['package.json']);
  });

  it('asks a person for everything, and stops at a no', async () => {
    app({ next: '16' });
    const answers = (last: string) => {
      const list = ['1', '', 'https://my.app', 'y', 'gid', 'hush', last];
      const questions: string[] = [];
      return { questions, options: { interactive: true, ask: async (question: string) => { questions.push(question); return list.shift()!; } } };
    };
    const no = answers('n');
    expect((await setup([], no.options)).code).toBe(1);
    expect(writes()).toEqual([]);
    expect(existsSync(join(f.app, 'authctl.json'))).toBe(false);

    const yes = answers('');
    const result = await setup([], yes.options);
    expect(result.code).toBe(0);
    expect(yes.questions).toHaveLength(7);
    // What Google needs is on the screen before the client id is asked for.
    expect(result.err).toContain('https://my.app/auth/callback');
    expect(await project()).toMatchObject({ name: 'my-app', siteUrl: 'https://my.app' });
    expect(result.out).toContain('authctl projects describe my_app');
  });

  it('signs a person in first when nobody is', async () => {
    app({});
    delete f.shell.AUTHCTL_TOKEN;
    delete f.shell.AUTHCTL_URL;
    // The address, the second project, no Google, and go on. The project has a site URL, so nobody asks for it.
    const list = [URL_, '2', 'n', ''];
    const result = await setup([], {
      interactive: true,
      ask: async () => list.shift()!,
      open: (url) => {
        void (async () => {
          const q = new URL(url).searchParams;
          expect(q.get('project')).toBeNull();
          const response = await f.api.asSession('root', 'POST', '/cli/approve', {
            name: q.get('name'), scope: q.get('scope'), challenge: q.get('challenge'), expiresInDays: Number(q.get('days')),
          });
          const { code } = ((await response.json()) as any).data;
          await fetch(`http://127.0.0.1:${q.get('port')}/?${new URLSearchParams({ code, state: q.get('state')! })}`);
        })();
      },
    });
    expect(result.code).toBe(0);
    expect(result.err).toContain(`not signed in to ${URL_}`);
    expect(JSON.parse(read('authctl.json')).project).toBe('app_one');
  });

  it('answers a script that nobody is signed in, or which flag is missing', async () => {
    app({ next: '16' });
    const missing = await setup();
    expect(missing.code).toBe(2);
    expect(missing.err).toMatch(/--project|--name/);
    delete f.shell.AUTHCTL_TOKEN;
    expect((await setup(['--name', 'my-app'])).code).toBe(3);
  });

  it('refuses before it starts when this admin or token cannot finish', async () => {
    app({ next: '16' });
    await f.admin('helper', 'admin');
    for (const token of [await f.token('helper'), await f.token('root', { scope: 'read' })]) {
      f.shell.AUTHCTL_TOKEN = token;
      f.calls.length = 0;
      const result = await setup(['--name', 'my-app']);
      expect(result.code).toBe(1);
      expect(writes()).toEqual([]);
      expect(existsSync(join(f.app, 'authctl.json'))).toBe(false);
    }
  });

  it('can be run again after it stopped half way', async () => {
    app({ next: '16' });
    const args = ['--name', 'my-app', '--provider', 'google', '--client-id', 'gid', '--client-secret-stdin'];
    const { default: service } = await import('../../src/index');
    const broken = await setup(args, {
      input: 'hush',
      fetch: async (url, init) => (init?.method === 'POST' && url.endsWith('/oauth')
        ? Response.json({ success: false, error: 'Down' }, { status: 500 })
        : service.fetch(new Request(url, init), f.env)),
    });
    expect(broken.code).toBe(1);
    const result = await setup([...args, '--json'], { input: 'hush' });
    expect(result.code).toBe(0);
    expect((await f.cli(['providers', 'list', '--json'])).json).toHaveLength(1);
  });

  it('leaves the agent config out when told to', async () => {
    app({ next: '16' });
    await setup(['--name', 'my-app', '--client', 'none']);
    expect(existsSync(join(f.app, '.mcp.json'))).toBe(false);
  });
});
