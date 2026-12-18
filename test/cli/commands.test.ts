import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EMAIL_SERVICES } from '../../cli/src/commands/email.ts';
import { TEMPLATE_TYPES } from '../../cli/src/commands/templates.ts';
import { emailService } from '../../src/services/email-service';
import { supabaseImportService } from '../../src/services/supabase-import-service';
import { INITIAL_SCHEMA } from '../../src/utils/setup';
import { cliFixture, type CliFixture } from '../helpers/cli';

describe('authctl commands', () => {
  let f: CliFixture;
  beforeEach(async () => { f = await cliFixture(); f.shell.AUTHCTL_TOKEN = await f.token(); });
  afterEach(() => { vi.restoreAllMocks(); f.close(); });

  /** Run a command that has to work, and give its JSON. */
  const ok = async (line: string, options: Parameters<CliFixture['cli']>[1] = {}) => {
    const result = await f.cli([...line.split(' '), '--json'], options);
    expect(result.err).toBe('');
    expect(result.code).toBe(0);
    return result.json;
  };

  describe('projects', () => {
    it('creates, reads, changes and deletes a project', async () => {
      const made = await ok('projects create --name my-app --site-url https://my.app --redirect-url https://my.app/a --redirect-url https://my.app/b');
      expect(made).toMatchObject({ id: 'my_app', siteUrl: 'https://my.app', redirectUrls: ['https://my.app/a', 'https://my.app/b'] });

      await ok('projects update my_app --jwt-expiry 900 --disable --add-redirect-url https://my.app/c --remove-redirect-url https://my.app/a');
      expect(await ok('projects get my_app')).toMatchObject({ jwtExpirySeconds: 900, enabled: false, redirectUrls: ['https://my.app/b', 'https://my.app/c'] });

      await f.cli(['projects', 'update', 'my_app', '--site-url', '', '--redirect-url', '', '--enable']);
      expect(await ok('projects get my_app')).toMatchObject({ siteUrl: null, redirectUrls: null, enabled: true });

      await ok('projects delete my_app --yes');
      expect((await f.cli(['projects', 'get', 'my_app'])).code).toBe(1);
    });

    it('shows a table by default', async () => {
      const { out } = await f.cli(['projects', 'list']);
      expect(out).toMatch(/^ID +NAME +ENVIRONMENT +STATUS/);
      expect(out).toContain('app_one');
    });

    it('describes what an app needs, and what is missing', async () => {
      const bare = await ok('projects describe app_one');
      expect(bare).toMatchObject({ baseUrl: 'https://auth.example.com', projectId: 'app_one', siteUrl: 'https://app.example.com', providers: [] });
      expect(bare.endpoints.login).toBe('POST https://auth.example.com/api/auth/app_one/login');
      expect(bare.missing.join('\n')).toMatch(/redirect URL/);
      expect(bare.missing.join('\n')).toMatch(/email provider/i);
      expect(bare.missing.join('\n')).not.toMatch(/CLIENT_ORIGINS/);

      await ok('projects update app_one --redirect-url https://other.example.com/callback');
      await ok('providers set google --project app_one --client-id gid --client-secret-stdin', { input: 's' });
      const full = await ok('projects describe app_one');
      expect(full.providers).toEqual([{
        name: 'google', enabled: true, clientId: 'gid',
        startUrl: 'https://auth.example.com/api/auth/app_one/oauth/google',
      }]);
      expect(full.missing.join('\n')).toMatch(/https:\/\/other\.example\.com.*CLIENT_ORIGINS/);
      expect(full.missing.join('\n')).not.toMatch(/redirect URL/);
    });

    it('describes a project with a token that is limited to it', async () => {
      f.shell.AUTHCTL_TOKEN = await f.token('root', { projectId: 'app_one' });
      expect((await ok('projects describe app_one')).projectId).toBe('app_one');
      expect((await f.cli(['projects', 'describe', 'app_two'])).code).toBe(1);
    });
  });

  describe('users', () => {
    const P = '--project app_one';

    it('creates, finds, changes and deletes a user by id or address', async () => {
      const made = await ok(`users create ${P} --email dana@example.com --name Dana --password-stdin`, { input: 'Secret-Pass-1\n' });
      expect(made.providers.map((p: any) => p.provider)).toEqual(['password']);
      expect((await ok(`users get dana@example.com ${P}`)).id).toBe(made.id);
      expect((await ok(`users get ${made.id} ${P}`)).email).toBe('dana@example.com');

      expect(await ok(`users update dana@example.com ${P} --email dana.l@example.com --verified`)).toMatchObject({ email: 'dana.l@example.com', emailVerified: 1, displayName: 'Dana' });
      expect((await ok(`users suspend dana.l@example.com ${P} --reason abuse`)).status).toBe('suspended');
      expect((await ok(`users restore dana.l@example.com ${P}`)).status).toBe('active');
      await ok(`users delete dana.l@example.com ${P} --yes`);
      expect((await f.cli(['users', 'get', 'dana.l@example.com', '--project', 'app_one'])).err).toContain('No user');
    });

    it('matches the whole address and never a part of one', async () => {
      await ok(`users create ${P} --email joanna@example.com`);
      expect((await f.cli(['users', 'delete', 'anna@example.com', '--project', 'app_one', '--yes'])).code).toBe(1);
      expect(await ok(`users list ${P}`)).toHaveLength(1);
    });

    it('takes a new password from a hidden prompt', async () => {
      await ok(`users create ${P} --email dana@example.com`);
      const before = f.sqlite.prepare('SELECT password_hash FROM app_one_users').get();
      const result = await f.cli(['users', 'update', 'dana@example.com', '--project', 'app_one', '--password'], {
        interactive: true, ask: async (_question, hidden) => { expect(hidden).toBe(true); return 'Other-Pass-1'; },
      });
      expect(result.code).toBe(0);
      expect(f.sqlite.prepare('SELECT password_hash FROM app_one_users').get()).not.toEqual(before);
    });

    it('lists in pages, with a search and a status', async () => {
      for (const n of [1, 2, 3]) await ok(`users create ${P} --email u${n}@example.com`);
      await ok(`users suspend u2@example.com ${P}`);
      expect(await ok(`users list ${P} --limit 2`)).toHaveLength(2);
      expect(await ok(`users list ${P} --limit 2 --offset 2`)).toHaveLength(1);
      expect((await ok(`users list ${P} --status suspended`)).map((u: any) => u.email)).toEqual(['u2@example.com']);
      expect(await ok(`users list ${P} --search u3`)).toHaveLength(1);
      expect((await f.cli(['users', 'list', '--project', 'app_one', '--limit', '2'])).out).toContain('2 of 3');
    });

    it('sends a password reset and a verification email', async () => {
      const reset = vi.spyOn(emailService, 'sendPasswordResetEmail').mockResolvedValue(undefined as any);
      const confirm = vi.spyOn(emailService, 'sendConfirmationEmail').mockResolvedValue(undefined as any);
      await ok(`users create ${P} --email dana@example.com`);
      await ok(`users reset-password dana@example.com ${P}`);
      await ok(`users resend-verification dana@example.com ${P}`);
      expect(reset).toHaveBeenCalledOnce();
      expect(confirm).toHaveBeenCalledOnce();
    });

    it('imports from Supabase, after a preview', async () => {
      const result = { totalUsers: 2, imported: 1, failed: 1, skipped: 0, errors: [{ email: 'x@example.com', reason: 'bad' }] };
      const preview = vi.spyOn(supabaseImportService, 'getImportPreview').mockResolvedValue({ totalCount: 2, sampleUsers: [] });
      const run = vi.spyOn(supabaseImportService, 'importUsers').mockResolvedValue(result);
      const line = `users import ${P} --supabase-url https://x.supabase.co --service-key-stdin`;
      expect((await ok(`${line} --preview`, { input: 'key' })).totalCount).toBe(2);
      expect(run).not.toHaveBeenCalled();
      expect(preview.mock.calls[0][1]).toBe('key');

      const done = await f.cli([...line.split(' '), '--preserve-ids', '--no-oauth'], { input: 'key\n' });
      expect(done.code).toBe(1);
      expect(done.out).toContain('x@example.com');
      expect(run.mock.calls[0][4]).toBe('key');
      expect(run.mock.calls[0][5]).toMatchObject({ skipExisting: true, preserveIds: true, importMetadata: true, preserveOAuth: false });
    });
  });

  describe('providers', () => {
    const P = '--project app_one';

    it('adds, changes, switches and removes a provider by its name', async () => {
      const made = await ok(`providers set google ${P} --client-id one --client-secret-stdin --audience ios-id`, { input: 'secret' });
      expect(made).toMatchObject({ providerName: 'google', clientId: 'one', enabled: true, hasClientSecret: true });
      expect(JSON.stringify(made)).not.toContain('secret"');

      // Only the id changes. The stored secret and the audience stay.
      const stored = () => f.sqlite.prepare('SELECT client_id, client_secret, additional_config, enabled FROM project_oauth_providers').get() as any;
      const before = stored();
      await ok(`providers set google ${P} --client-id two`);
      expect(stored()).toEqual({ ...before, client_id: 'two' });

      await ok(`providers disable google ${P}`);
      expect(stored().enabled).toBe(0);
      await ok(`providers enable google ${P}`);
      expect((await ok(`providers list ${P}`))[0].enabled).toBe(true);
      await ok(`providers remove google ${P} --yes`);
      expect(await ok(`providers list ${P}`)).toEqual([]);
    });

    it('needs an id and a secret the first time', async () => {
      expect((await f.cli(['providers', 'set', 'github', '--project', 'app_one', '--client-id', 'x'])).err).toContain('--client-secret-stdin');
      expect((await f.cli(['providers', 'enable', 'github', '--project', 'app_one'])).code).toBe(1);
    });

    it('says which URLs to register with the provider', async () => {
      await ok('projects update app_one --redirect-url https://app.example.com/callback');
      const { out } = await f.cli(['providers', 'set', 'google', '--project', 'app_one', '--client-id', 'x', '--client-secret-stdin'], { input: 's' });
      expect(out).toContain('https://app.example.com/callback');
    });
  });

  describe('templates', () => {
    const file = (text: string) => {
      const path = join(mkdtempSync(join(f.home, 't-')), 'body.html');
      writeFileSync(path, text);
      return path;
    };

    it('knows the types that the database takes', () => {
      const check = /CREATE TABLE IF NOT EXISTS email_templates[\s\S]*?CHECK\s*\(type IN \(([^)]*)\)/.exec(INITIAL_SCHEMA)![1];
      expect([...TEMPLATE_TYPES].sort()).toEqual([...check.matchAll(/'(\w+)'/g)].map((m) => m[1]).sort());
    });

    it('gives a project its own version, keeps what was left out, and goes back', async () => {
      const [system] = (await ok('templates list')).filter((t: any) => t.type === 'welcome');
      const own = await ok(`templates set welcome --project app_one --html ${file('<p>Hi from app one</p>')}`);
      expect(own).toMatchObject({ projectId: 'app_one', subject: system.subject, bodyHtml: '<p>Hi from app one</p>' });

      const { out } = await f.cli(['templates', 'get', 'welcome', '--project', 'app_one', '--part', 'html']);
      expect(out).toBe('<p>Hi from app one</p>\n');
      expect((await ok('templates get welcome')).bodyHtml).toBe(system.bodyHtml);

      await ok('templates reset welcome --project app_one --yes');
      expect((await ok('templates get welcome --project app_one')).bodyHtml).toBe(system.bodyHtml);
      expect((await f.cli(['templates', 'reset', 'welcome', '--project', 'app_one', '--yes'])).code).toBe(1);
    });

    it('changes the default for every project when no project is named', async () => {
      await f.cli(['templates', 'set', 'otp', '--subject', 'Your code']);
      expect((await ok('templates get otp --project app_two')).subject).toBe('Your code');
    });

    it('shows which templates a project has made its own', async () => {
      await f.cli(['templates', 'set', 'otp', '--subject', 'Your code', '--project', 'app_one']);
      const list = await ok('templates list --project app_one');
      expect(list.filter((t: any) => t.own).map((t: any) => t.type)).toEqual(['otp']);
    });
  });

  describe('email providers', () => {
    it('knows the services that the API takes', () => {
      const type = /export type EmailProviderType =([^;]*);/.exec(readFileSync('src/types/index.ts', 'utf8'))![1];
      expect([...EMAIL_SERVICES].sort()).toEqual([...type.matchAll(/'(\w+)'/g)].map((m) => m[1]).filter((name) => name !== 'custom').sort());
    });

    it('adds, changes and removes one by name, and keeps the stored secret', async () => {
      const line = 'email set main --service mailgun --from-email hi@example.com --config domain=mg.example.com --default --secrets-stdin';
      const made = await ok(line, { input: 'apiKey=top=secret\n' });
      expect(made).toMatchObject({ name: 'main', type: 'api', isDefault: true, enabled: true, config: { domain: 'mg.example.com', apiKey: '********' } });

      await ok('email set main --config region=eu --from-name Auth');
      const row = f.sqlite.prepare('SELECT config, from_name FROM email_providers').get() as any;
      expect(JSON.parse(row.config)).toEqual({ domain: 'mg.example.com', apiKey: 'top=secret', region: 'eu' });
      expect(row.from_name).toBe('Auth');

      expect(await ok('email list')).toHaveLength(1);
      await ok('email remove main --yes');
      expect(await ok('email list')).toEqual([]);
    });

    it('moves the default to a new one', async () => {
      const add = (name: string) => ok(`email set ${name} --service resend --from-email hi@example.com --default --secrets-stdin`, { input: 'apiKey=x' });
      await add('old');
      await add('new');
      expect((await ok('email list')).filter((p: any) => p.isDefault).map((p: any) => p.name)).toEqual(['new']);
    });

    it('takes SMTP settings with their types', async () => {
      const made = await ok('email set post --service smtp --from-email hi@example.com --config host=smtp.example.com --config port=587 --config secure=true --secrets-stdin', { input: 'password=x' });
      expect(made).toMatchObject({ type: 'smtp', config: { host: 'smtp.example.com', port: 587, secure: true } });
    });

    it('refuses a secret in --config, and a new one without what it needs', async () => {
      const result = await f.cli(['email', 'set', 'main', '--config', 'apiKey=hush-hush']);
      expect(result.code).toBe(2);
      expect(result.err).toContain('--secrets-stdin');
      expect(result.err).not.toContain('hush-hush');
      expect((await f.cli(['email', 'set', 'main'])).err).toContain('--service');
    });
  });

  it('reads and changes the settings', async () => {
    expect(await ok('settings set --theme dark --keep-logs false')).toMatchObject({ theme: 'dark', keep_logs: false });
    expect(await ok('settings get')).toMatchObject({ theme: 'dark', keep_logs: false });
  });

  it('reads the audit log of a project', async () => {
    await ok('projects update app_one --description x');
    await ok('projects update app_two --description x');
    const logs = await ok('audit --project app_one --event project_updated --limit 5');
    expect(logs).toHaveLength(1);
    const { out } = await f.cli(['audit']);
    expect(out).toContain('project_updated');
    expect(out).toContain('PUT /api/admin/projects/app_two (test)');
  });

  it('lists the admins', async () => {
    expect((await ok('admins list')).map((a: any) => a.email)).toEqual(['root@example.com']);
  });

  it('ends another token', async () => {
    const other = await f.token('root', { name: 'old laptop' });
    const { id } = (await ok('tokens list')).find((t: any) => t.name === 'old laptop');
    await ok(`tokens revoke ${id} --yes`);
    f.shell.AUTHCTL_TOKEN = other;
    expect((await f.cli(['projects', 'list'])).code).toBe(1);
  });

  it('never repeats a password that was typed as an argument', async () => {
    const result = await f.cli(['users', 'create', '--project', 'app_one', '--email', 'a@example.com', '--password', 'hush-hush']);
    expect(result.code).toBe(2);
    expect(result.err).toContain('--password-stdin');
    expect(result.err).not.toContain('hush-hush');
  });

  it('says what a read-only token cannot do', async () => {
    f.shell.AUTHCTL_TOKEN = await f.token('root', { scope: 'read' });
    const result = await f.cli(['projects', 'update', 'app_one', '--description', 'x']);
    expect(result.code).toBe(1);
    expect(result.err).toContain('only read');
  });
});
