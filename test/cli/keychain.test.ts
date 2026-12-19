import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { macKeychain } from '../../cli/src/keychain.ts';
import { URL_, cliFixture, type CliFixture } from '../helpers/cli';

describe('the token in the keychain', () => {
  let f: CliFixture;
  let kept: Map<string, string>;
  let keychain: { get(a: string): string | undefined; set(a: string, s: string): boolean; remove(a: string): void };
  beforeEach(async () => {
    f = await cliFixture();
    delete f.shell.AUTHCTL_URL;
    kept = new Map();
    keychain = { get: (a) => kept.get(a), set: (a, s) => { kept.set(a, s); return true; }, remove: (a) => { kept.delete(a); } };
  });
  afterEach(() => f.close());

  const file = () => readFileSync(join(f.home, '.config/authctl/config.json'), 'utf8');
  const login = (args: string[] = []) => f.cli(['login', '--url', URL_, ...args], {
    keychain,
    open: (url) => {
      void (async () => {
        const q = new URL(url).searchParams;
        const response = await f.api.asSession('root', 'POST', '/cli/approve', {
          name: q.get('name'), scope: q.get('scope'), challenge: q.get('challenge'), expiresInDays: Number(q.get('days')),
        });
        const { code } = ((await response.json()) as any).data;
        await fetch(`http://127.0.0.1:${q.get('port')}/?${new URLSearchParams({ code, state: q.get('state')! })}`);
      })();
    },
  });

  it('keeps the token there and not in the file', async () => {
    expect((await login()).code).toBe(0);
    expect([...kept.values()]).toEqual([expect.stringMatching(/^aat_/)]);
    expect(file()).not.toContain('aat_');
    expect((await f.cli(['projects', 'list', '--json'], { keychain })).json).toHaveLength(2);
    expect((await f.cli(['envs', 'list', '--json'])).json).toEqual([{ name: 'production', url: URL_, current: true }]);
  });

  it('keeps one for each environment, and takes it out at logout', async () => {
    await login();
    await login(['--env', 'dev']);
    expect(kept.size).toBe(2);
    expect((await f.cli(['logout', '--env', 'dev'], { keychain })).code).toBe(0);
    expect(kept.size).toBe(1);
    expect((await f.cli(['whoami'], { keychain })).code).toBe(0);
  });

  it('uses the file where the keychain does not take it', async () => {
    keychain.set = () => false;
    expect((await login()).code).toBe(0);
    expect(file()).toContain('aat_');
    expect((await f.cli(['whoami'], { keychain })).code).toBe(0);
  });

  it('still reads a token that an older version left in the file', async () => {
    mkdirSync(join(f.home, '.config/authctl'), { recursive: true });
    writeFileSync(join(f.home, '.config/authctl/config.json'), JSON.stringify({ current: 'production', envs: { production: { url: URL_, token: await f.token() } } }));
    expect((await f.cli(['whoami'], { keychain })).code).toBe(0);
    await login();
    expect(file()).not.toContain('aat_');
  });

  it('asks for a sign-in when the keychain lost it', async () => {
    await login();
    kept.clear();
    const result = await f.cli(['projects', 'list'], { keychain });
    expect(result.code).toBe(3);
    expect(result.err).toContain('authctl login');
    const logout = await f.cli(['logout'], { keychain });
    expect(logout.code).toBe(0);
    expect(logout.out).toContain('end it in the admin');
  });

  it('takes only plain names for an environment', async () => {
    expect((await login(['--env', 'a" -w "x'])).code).toBe(2);
    expect(kept.size).toBe(0);
  });
});

describe('the macOS keychain', () => {
  it('gives the token on stdin and never as an argument, and checks that it arrived', () => {
    const runs: Array<{ args: string[]; input?: string }> = [];
    const keychain = macKeychain('authctl', (args, input) => { runs.push({ args, input }); return args[0] === 'find-generic-password' ? 'aat_abc\n' : ''; });
    expect(keychain.set('production https://auth.example.com', 'aat_abc')).toBe(true);
    expect(runs.map(({ args }) => args.join(' ')).join()).not.toContain('aat_');
    expect(runs[0].input).toContain('aat_abc');
    expect(keychain.set('production https://auth.example.com', 'aat_other')).toBe(false);
  });

  it('refuses what could end the quotes, and lives with a keychain that is locked', () => {
    const keychain = macKeychain('authctl', () => { throw new Error('locked'); });
    expect(keychain.set('a"b', 'aat_abc')).toBe(false);
    expect(keychain.set('a', 'x" -A')).toBe(false);
    expect(keychain.set('a', 'aat_abc')).toBe(false);
    expect(keychain.get('a')).toBeUndefined();
    expect(() => keychain.remove('a')).not.toThrow();
  });
});
