import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { COMMANDS } from '../../cli/src/commands/index.ts';
import { cliFixture, type CliFixture } from '../helpers/cli';

describe('authctl usage', () => {
  let f: CliFixture;
  beforeEach(async () => { f = await cliFixture(); f.shell.AUTHCTL_TOKEN = await f.token(); });
  afterEach(() => f.close());

  it('lists every command in its help, and answers --help for each one', async () => {
    const help = await f.cli(['--help']);
    expect(help.code).toBe(0);
    for (const command of COMMANDS) {
      expect(help.out).toContain(command.name);
      const own = await f.cli([...command.name.split(' '), '--help']);
      expect(own.code).toBe(0);
      expect(own.out).toContain(`authctl ${command.name}`);
    }
  });

  it('tells its version', async () => {
    const { default: own } = await import('../../cli/package.json');
    expect(await f.cli(['--version'])).toMatchObject({ code: 0, out: `${own.version}\n` });
  });

  it('shows the commands of a group', async () => {
    const help = await f.cli(['projects', '--help']);
    expect(help.out).toContain('projects create');
    expect(help.out).not.toContain('users create');
  });

  it.each([
    [[], 'Usage'],
    [['nope'], 'nope'],
    [['projects', 'nope'], 'projects nope'],
    [['projects', 'list', '--nope'], '--nope'],
    [['projects', 'get'], 'PROJECT'],
    [['projects', 'get', 'a', 'b'], 'b'],
    [['projects', 'create'], '--name'],
    [['users', 'list'], '--project'],
    [['projects', 'create', '--name', 'x-app', '--environment', 'moon'], 'production'],
    [['projects', 'update', 'app_one', '--enable', '--disable'], '--disable'],
    [['projects', 'update', 'app_one', '--jwt-expiry', 'soon'], '--jwt-expiry'],
    [['projects', 'update', 'app_one'], 'Nothing to change'],
  ])('answers 2 for wrong usage: %j', async (args, mentions) => {
    const result = await f.cli(args);
    expect(result.code).toBe(2);
    expect(result.err).toContain(mentions);
    expect(f.calls.filter((call) => !call.startsWith('GET'))).toEqual([]);
  });

  it('never takes a secret as an argument, and says how to give it', async () => {
    const result = await f.cli(['providers', 'set', 'google', '--project', 'app_one', '--client-id', 'x', '--client-secret', 'hush-hush']);
    expect(result.code).toBe(2);
    expect(result.err).toContain('--client-secret-stdin');
    expect(result.err).not.toContain('hush-hush');
  });

  it('answers 1 with the words of the API when it refuses', async () => {
    const result = await f.cli(['projects', 'get', 'nope']);
    expect(result.code).toBe(1);
    expect(result.err).toContain('Project not found');
  });

  it('gives errors as JSON on stderr with --json, and keeps stdout empty', async () => {
    const result = await f.cli(['projects', 'get', 'nope', '--json']);
    expect(JSON.parse(result.err)).toEqual({ error: 'Project not found', status: 404 });
    expect(result.out).toBe('');
  });

  it('takes the global flags before the command too', async () => {
    expect((await f.cli(['--json', 'projects', 'list'])).json).toHaveLength(2);
  });

  it('prints what it would send with --dry-run, sends nothing and masks secrets', async () => {
    f.calls.length = 0;
    const result = await f.cli(['users', 'create', '--project', 'app_one', '--email', 'dana@example.com', '--password-stdin', '--dry-run', '--json'], { input: 'Secret-Pass-1\n' });
    expect(result.code).toBe(0);
    expect(result.json).toEqual({
      dryRun: true, method: 'POST', path: '/api/admin/projects/app_one/users',
      body: { email: 'dana@example.com', password: '********' },
    });
    expect(f.calls).toEqual([]);
  });

  it('asks before a delete, and needs --yes where nobody can answer', async () => {
    const alone = await f.cli(['projects', 'delete', 'app_two']);
    expect(alone.code).toBe(2);
    expect(alone.err).toContain('--yes');

    const declined = await f.cli(['projects', 'delete', 'app_two'], { interactive: true, ask: async () => 'app_one' });
    expect(declined.code).toBe(1);
    expect((await f.cli(['projects', 'get', 'app_two'])).code).toBe(0);

    const agreed = await f.cli(['projects', 'delete', 'app_two'], { interactive: true, ask: async () => 'app_two' });
    expect(agreed.code).toBe(0);
    expect((await f.cli(['projects', 'get', 'app_two'])).code).toBe(1);
  });

  it('strips control characters from what users typed, so a name cannot drive the terminal', async () => {
    await f.cli(['users', 'create', '--project', 'app_one', '--email', 'eve@example.com', '--name', 'Eve\u001b[2J\u0007']);
    const list = await f.cli(['users', 'list', '--project', 'app_one']);
    expect(list.out).toContain('Eve');
    // eslint-disable-next-line no-control-regex
    expect(list.out).not.toMatch(/[\u0007\u001b]/);
  });

  it('says so when the service cannot be reached', async () => {
    const result = await f.cli(['projects', 'list'], { fetch: async () => { throw new TypeError('fetch failed'); } });
    expect(result.code).toBe(1);
    expect(result.err).toContain('https://auth.example.com');
  });

  it('says what came back when it is not the API that answers', async () => {
    const result = await f.cli(['projects', 'list'], { fetch: async () => new Response('<html>', { status: 502 }) });
    expect(result.code).toBe(1);
    expect(result.err).toContain('502');
  });
});
