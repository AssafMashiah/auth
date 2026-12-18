import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { oauthService } from '../../src/services/oauth-service';
import { cliFixture, type CliFixture } from '../helpers/cli';

describe('authctl doctor', () => {
  let f: CliFixture;
  beforeEach(async () => { f = await cliFixture(); f.shell.AUTHCTL_TOKEN = await f.token(); });
  afterEach(() => { vi.restoreAllMocks(); f.close(); });
  const ok = async (line: string, options = {}) => expect((await f.cli(line.split(' '), options)).code, line).toBe(0);

  it('names each problem with the command that fixes it, and answers 1', async () => {
    const result = await f.cli(['doctor', 'app_two', '--json']);
    expect(result.code).toBe(1);
    const problems = result.json.checks.filter((check: any) => !check.ok);
    expect(problems.map((check: any) => check.fix).join('\n')).toMatch(/authctl projects update app_two --add-redirect-url/);
    expect(problems.every((check: any) => check.fix)).toBe(true);
    expect((await f.cli(['doctor', 'app_two'])).out).toContain('Fix: ');
  });

  it('answers 0 when everything is in place', async () => {
    await ok('projects update app_one --redirect-url https://app.example.com/callback');
    await ok('email set main --service resend --from-email a@example.com --default --secrets-stdin', { input: 'apiKey=x' });
    const result = await f.cli(['doctor', 'app_one', '--json']);
    expect(result.json.checks.filter((check: any) => !check.ok)).toEqual([]);
    expect(result.code).toBe(0);
  });

  it('checks the sign-in alone without a project', async () => {
    const result = await f.cli(['doctor', '--json']);
    expect(result.code).toBe(0);
    expect(result.json.checks.map((check: any) => check.name)).toEqual(['service', 'sign-in']);
  });

  it('warns before the token ends', async () => {
    f.sqlite.prepare('UPDATE admin_api_tokens SET expires_at = ?').run(new Date(Date.now() + 3 * 86400_000).toISOString());
    const result = await f.cli(['doctor', '--json']);
    expect(result.code).toBe(1);
    expect(result.json.checks[1]).toMatchObject({ ok: false, fix: expect.stringContaining('authctl login') });
  });

  it('says that nobody is signed in, after it looked at the service', async () => {
    f.shell.AUTHCTL_TOKEN = 'aat_wrong';
    const result = await f.cli(['doctor']);
    expect(result.code).toBe(3);
    expect(result.err).toContain('authctl login');
  });
});

describe('authctl test', () => {
  let f: CliFixture;
  beforeEach(async () => { f = await cliFixture(); f.shell.AUTHCTL_TOKEN = await f.token(); });
  afterEach(() => { vi.restoreAllMocks(); f.close(); });

  it('sends the admin a test email', async () => {
    const sent: any[] = [];
    Object.assign(f.env, { EMAIL_FROM: 'a@example.com', EMAIL: { send: async (message: any) => { sent.push(message); } } });
    const result = await f.cli(['test', 'email', 'welcome', '--project', 'app_one']);
    expect(result.code).toBe(0);
    expect(result.out).toContain('root@example.com');
    expect(sent[0].to).toBe('root@example.com');
    expect((await f.cli(['test', 'email', '--project', 'app_one', '--json'])).json.type).toBe('welcome');
  });

  it('signs a user in with a password, shows who it is and signs out again', async () => {
    await f.cli(['users', 'create', '--project', 'app_one', '--email', 'dana@example.com', '--password-stdin'], { input: 'Secret-Pass-1' });
    const result = await f.cli(['test', 'login', '--project', 'app_one', '--email', 'dana@example.com', '--password-stdin', '--json'], { input: 'Secret-Pass-1' });
    expect(result.json).toMatchObject({ ok: true, user: { email: 'dana@example.com' } });
    expect(result.out).not.toMatch(/accessToken|refreshToken|eyJ/);
    expect(f.calls.at(-1)).toBe('POST /api/auth/app_one/logout');

    const wrong = await f.cli(['test', 'login', '--project', 'app_one', '--email', 'dana@example.com', '--password-stdin'], { input: 'nope' });
    expect(wrong.code).toBe(1);
  });

  describe('with a provider', () => {
    const CALLBACK = 'http://localhost:48976/callback';
    const line = ['test', 'login', '--project', 'app_one', '--provider', 'google', '--port', '48976'];
    const redirects = async () => (await f.cli(['projects', 'get', 'app_one', '--json'])).json.redirectUrls;
    /** Google in the browser: it sends the person back with a code. */
    const google = (change: (back: URL) => void = () => {}) => (url: string) => {
      const asked = new URL(url);
      expect(asked.hostname).toBe('accounts.google.com');
      const back = new URL(asked.searchParams.get('redirect_uri')!);
      back.search = new URLSearchParams({ code: 'google-code', state: asked.searchParams.get('state')! }).toString();
      change(back);
      void fetch(back.toString().replace('localhost', '127.0.0.1'));
    };

    beforeEach(async () => {
      await f.cli(['providers', 'set', 'google', '--project', 'app_one', '--client-id', 'gid', '--client-secret-stdin'], { input: 's' });
      await f.cli(['projects', 'update', 'app_one', '--redirect-url', 'https://app.example.com/callback']);
      vi.spyOn(oauthService, 'handleCallback').mockResolvedValue({
        user: { id: 'u1', email: 'dana@example.com' }, accessToken: 'secret-access', refreshToken: 'secret-refresh', accountCreated: true,
      } as any);
    });

    it('goes through the whole sign-in, and takes its own address off the project again', async () => {
      const asked: string[] = [];
      const result = await f.cli([...line, '--json'], {
        interactive: true, open: google(), ask: async (question) => { asked.push(question); return 'y'; },
      });
      expect(result.json).toMatchObject({ ok: true, accountCreated: true, user: { email: 'dana@example.com' } });
      expect(result.out).not.toContain('secret-');
      expect(asked.join()).toContain(CALLBACK);
      expect(await redirects()).toEqual(['https://app.example.com/callback']);
      expect(oauthService.handleCallback).toHaveBeenCalledWith(expect.anything(), 'app_one', 'google', 'google-code', CALLBACK, expect.any(String), undefined);
    });

    it('takes the address off again when the sign-in fails', async () => {
      const result = await f.cli([...line, '--yes'], {
        open: google((back) => { back.searchParams.delete('code'); back.searchParams.set('error', 'access_denied'); }),
      });
      expect(result.code).toBe(1);
      expect(result.err).toContain('access_denied');
      expect(await redirects()).toEqual(['https://app.example.com/callback']);
    });

    it('leaves an address alone that the project had before', async () => {
      await f.cli(['projects', 'update', 'app_one', '--add-redirect-url', CALLBACK]);
      expect((await f.cli(line, { open: google() })).code).toBe(0);
      expect(await redirects()).toContain(CALLBACK);
    });

    it('changes the project only after a yes', async () => {
      const result = await f.cli(line, { open: () => { throw new Error('Too early'); } });
      expect(result.code).toBe(2);
      expect(await redirects()).toEqual(['https://app.example.com/callback']);
    });
  });

  it('needs to know which way to sign in', async () => {
    expect((await f.cli(['test', 'login', '--project', 'app_one'])).code).toBe(2);
  });
});
