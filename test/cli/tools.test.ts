import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { COMMANDS } from '../../cli/src/commands/index.ts';
import { URL_, cliFixture, type CliFixture } from '../helpers/cli';

describe('authctl tools', () => {
  let f: CliFixture;
  beforeEach(async () => { f = await cliFixture(); f.shell.AUTHCTL_TOKEN = await f.token(); });
  afterEach(() => f.close());

  const ok = async (args: string[], options: Parameters<CliFixture['cli']>[1] = {}) => {
    const result = await f.cli([...args, '--json'], options);
    expect(result.err).toBe('');
    expect(result.code).toBe(0);
    return result.json;
  };

  describe('api', () => {
    it('lists the tools of the service as it runs now, and finds them by words', async () => {
      const all = await ok(['api', 'list']);
      expect(all.length).toBeGreaterThan(40);
      expect(all.map((tool: any) => tool.name)).toContain('get_integration_guide');
      const found = await ok(['api', 'search', 'email', 'template']);
      expect(found.map((tool: any) => tool.name)).toContain('set_project_email_template');
      expect(found.length).toBeLessThan(all.length);
      expect((await f.cli(['api', 'list'])).out).toMatch(/^NAME +KIND +TITLE/);
    });

    it('shows the fields of one tool', async () => {
      expect((await ok(['api', 'show', 'get_project'])).inputSchema.properties).toHaveProperty('projectId');
      const none = await f.cli(['api', 'show', 'nope']);
      expect(none.code).toBe(1);
      expect(none.err).toContain('authctl api search');
    });

    it('calls a tool and prints its answer', async () => {
      const answer = await ok(['api', 'call', 'get_project', '--data', '{"projectId":"app_one"}']);
      expect(answer.data.id).toBe('app_one');
      const fromStdin = await ok(['api', 'call', 'get_project', '--data', '-'], { input: '{"projectId":"app_two"}' });
      expect(fromStdin.data.id).toBe('app_two');
    });

    it('fills in the project of the app', async () => {
      writeFileSync(join(f.app, 'authctl.json'), JSON.stringify({ url: URL_, project: 'app_two' }));
      expect((await ok(['api', 'call', 'get_project'])).data.id).toBe('app_two');
      expect((await ok(['api', 'call', 'whoami'])).data.admin.id).toBe('root');
    });

    it('shows a change with --dry-run, and asks before something is removed', async () => {
      const dry = await ok(['api', 'call', 'set_oauth_provider', '--dry-run', '--data', '{"projectId":"app_one","providerName":"google","clientId":"x","clientSecret":"hush"}']);
      expect(dry).toEqual({ dryRun: true, method: 'CALL', path: 'set_oauth_provider', body: { projectId: 'app_one', providerName: 'google', clientId: 'x', clientSecret: '********' } });
      expect((await ok(['api', 'call', 'get_project', '--dry-run', '--data', '{"projectId":"app_one"}'])).data.id).toBe('app_one');

      const unasked = await f.cli(['api', 'call', 'delete_project', '--data', '{"projectId":"app_two"}']);
      expect(unasked.code).toBe(2);
      expect((await f.cli(['projects', 'get', 'app_two'])).code).toBe(0);
      await ok(['api', 'call', 'delete_project', '--yes', '--data', '{"projectId":"app_two"}']);
      expect((await f.cli(['projects', 'get', 'app_two'])).code).toBe(1);
    });

    it('fails with the words of the service, for a refusal and for wrong fields', async () => {
      const refused = await f.cli(['api', 'call', 'get_project', '--data', '{"projectId":"nope"}']);
      expect(refused.code).toBe(1);
      expect(refused.err).toContain('Project not found');
      expect((await f.cli(['api', 'call', 'get_project', '--data', '{"nope":1}'])).code).toBe(1);
      expect((await f.cli(['api', 'call', 'get_project', '--data', 'nope'])).code).toBe(2);
      expect((await f.cli(['api', 'call', 'get_project', '--data', '[1]'])).code).toBe(2);
    });

    it('answers 3 when the token is no longer good', async () => {
      f.shell.AUTHCTL_TOKEN = 'aat_wrong';
      expect((await f.cli(['api', 'list'])).code).toBe(3);
    });
  });

  describe('logs', () => {
    const log = (id: string, at: string, type = 'user_login') =>
      f.sqlite.prepare("INSERT INTO audit_logs (id, project_id, event_type, created_at) VALUES (?, 'app_one', ?, ?)").run(id, type, at);

    it('follows the log: each entry once, the oldest first, as it happens', async () => {
      log('a', '2030-01-01 10:00:00');
      log('b', '2030-01-01 10:00:01');
      let looks = 0;
      const result = await f.cli(['logs', 'tail', '--project', 'app_one', '--json'], {
        sleep: async () => {
          looks += 1;
          if (looks === 1) log('c', '2030-01-01 10:00:01');
          if (looks === 2) log('d', '2030-01-01 10:00:05');
          if (looks === 4) throw new Error('stopped');
        },
      });
      const lines = result.out.trim().split('\n').map((line) => JSON.parse(line).id);
      expect(lines).toEqual(['a', 'b', 'c', 'd']);
    });

    it('goes on after the service could not be reached for a moment', async () => {
      log('a', '2030-01-01 10:00:00');
      let looks = 0;
      let down = false;
      const { default: app } = await import('../../src/index');
      const result = await f.cli(['logs', 'tail', '--project', 'app_one'], {
        fetch: async (url, init) => {
          if (down) throw new TypeError('fetch failed');
          return app.fetch(new Request(url, init), f.env);
        },
        sleep: async () => {
          looks += 1;
          down = looks === 1;
          if (looks === 2) log('late', '2030-01-01 10:00:09', 'user_logout');
          if (looks === 3) throw new Error('stopped');
        },
      });
      expect(result.out).toContain('user_logout');
      expect(result.err).toContain('Could not reach');
    });

    it('refuses to ask more than once a second', async () => {
      expect((await f.cli(['logs', 'tail', '--interval', '0'])).code).toBe(2);
    });
  });

  describe('open', () => {
    it('opens the admin at a project for a person, and only prints the address for a script', async () => {
      const opened: string[] = [];
      const open = (url: string) => { opened.push(url); };
      const person = await f.cli(['open', 'app_one'], { open, interactive: true });
      expect(opened).toEqual([`${URL_}/admin/projects/app_one`]);
      expect(person.out).toContain(opened[0]);
      expect((await f.cli(['open'], { open })).out).toBe(`${URL_}/admin/\n`);
      expect(opened).toHaveLength(1);
    });
  });

  describe('completion and commands', () => {
    it('gives a script that the shell accepts, with every command in it', async () => {
      for (const shell of ['bash', 'zsh', 'fish']) {
        const { out, code } = await f.cli(['completion', shell]);
        expect(code).toBe(0);
        for (const word of ['projects', 'reset-password', 'setup']) expect(out, shell).toContain(word);
      }
      expect((await f.cli(['completion', 'tcsh'])).code).toBe(2);
    });

    it('completes a group, its commands and the flags of a command', async () => {
      const { out } = await f.cli(['completion', 'bash']);
      const complete = (...words: string[]) => execFileSync('/bin/bash', ['-c', `${out}
COMP_WORDS=(${words.map((word) => `'${word}'`).join(' ')}); COMP_CWORD=${words.length - 1}; _authctl; printf '%s\\n' "\${COMPREPLY[@]}"`], { encoding: 'utf8' }).trim().split('\n');
      expect(complete('authctl', 'proj')).toEqual(['projects']);
      expect(complete('authctl', 'projects', 'de')).toEqual(['delete', 'describe']);
      expect(complete('authctl', 'projects', 'create', '--site')).toEqual(['--site-url']);
      expect(complete('authctl', 'whoami', '--js')).toEqual(['--json']);
    });

    it('describes every command for an agent', async () => {
      const commands = await ok(['commands']);
      expect(commands).toHaveLength(COMMANDS.length);
      expect(commands.find((c: any) => c.name === 'projects create')).toMatchObject({
        args: [], flags: expect.arrayContaining([{ name: '--name', value: 'NAME', required: true, help: expect.any(String) }]),
      });
    });
  });

  describe('mcp', () => {
    const claude = () => JSON.parse(readFileSync(join(f.app, '.mcp.json'), 'utf8'));

    it('adds the server to the app and keeps what is there, without a secret', async () => {
      writeFileSync(join(f.app, '.mcp.json'), JSON.stringify({ other: 1, mcpServers: { mine: { command: 'x' } } }));
      await ok(['mcp', 'add']);
      expect(claude()).toEqual({
        other: 1,
        mcpServers: {
          mine: { command: 'x' },
          auth: { type: 'http', url: `${URL_}/mcp`, headers: { Authorization: 'Bearer ${AUTH_MCP_TOKEN}' } },
        },
      });
      expect(readFileSync(join(f.app, '.mcp.json'), 'utf8')).not.toContain('aat_');
      await ok(['mcp', 'remove']);
      expect(claude()).toEqual({ other: 1, mcpServers: { mine: { command: 'x' } } });
    });

    it('knows how Cursor writes it', async () => {
      await ok(['mcp', 'add', '--client', 'cursor']);
      expect(JSON.parse(readFileSync(join(f.app, '.cursor/mcp.json'), 'utf8')).mcpServers.auth)
        .toEqual({ url: `${URL_}/mcp`, headers: { Authorization: 'Bearer ${env:AUTH_MCP_TOKEN}' } });
    });

    it('changes nothing with --dry-run, and never overwrites a file it cannot read', async () => {
      await ok(['mcp', 'add', '--dry-run']);
      expect(existsSync(join(f.app, '.mcp.json'))).toBe(false);
      writeFileSync(join(f.app, '.mcp.json'), '{ // a comment\n}');
      expect((await f.cli(['mcp', 'add'])).code).toBe(1);
      expect(readFileSync(join(f.app, '.mcp.json'), 'utf8')).toContain('a comment');
    });

    it('says how to get the token', async () => {
      const result = await f.cli(['mcp', 'add']);
      expect(result.out).toContain('AUTH_MCP_TOKEN');
      expect(result.out).toContain('authctl tokens create');
    });
  });

  describe('web origins', () => {
    it('sets, adds and removes them', async () => {
      await ok(['projects', 'update', 'app_one', '--web-origin', 'https://a.example.com', '--web-origin', 'https://b.example.com']);
      await ok(['projects', 'update', 'app_one', '--add-web-origin', 'https://c.example.com', '--remove-web-origin', 'https://a.example.com']);
      expect((await ok(['projects', 'get', 'app_one'])).webOrigins).toEqual(['https://b.example.com', 'https://c.example.com']);
      expect((await f.cli(['projects', 'get', 'app_one'])).out).toMatch(/Web origins +https:\/\/b\.example\.com, https:\/\/c/);
      await ok(['projects', 'update', 'app_one', '--web-origin', '']);
      expect((await ok(['projects', 'get', 'app_one'])).webOrigins).toBeNull();
      expect((await f.cli(['projects', 'update', 'app_one', '--web-origin', 'https://a.example.com', '--add-web-origin', 'https://b.example.com'])).code).toBe(2);
    });
  });

  it('keeps the config of the app out of folders it was not asked for', async () => {
    mkdirSync(join(f.app, 'sub'));
    await ok(['mcp', 'add'], { cwd: join(f.app, 'sub') });
    expect(existsSync(join(f.app, 'sub/.mcp.json'))).toBe(true);
    expect(existsSync(join(f.app, '.mcp.json'))).toBe(false);
  });
});
