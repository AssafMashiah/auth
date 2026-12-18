import { seg } from '../api.ts';
import { pick } from '../ask.ts';
import { given, somethingToChange, type Command, type Context } from '../command.ts';
import { CliError, UsageError } from '../errors.ts';
import { table } from '../format.ts';

export const EMAIL_SERVICES = [
  'sendgrid', 'postmark', 'mailgun', 'brevo', 'mailersend', 'mailchimp', 'mailjet', 'smtp2go', 'mailtrap', 'resend',
  'cloudflare', 'cloudflare_binding', 'smtp',
] as const;

/** The same names that the service hides in its answers. */
const SECRET_SETTING = /key|secret|token|password/i;

function settings(lines: string[], secret: boolean): Record<string, string | number | boolean> {
  return Object.fromEntries(lines.map((line) => {
    const at = line.indexOf('=');
    const name = line.slice(0, at).trim();
    const value = line.slice(at + 1);
    if (at < 1) throw new UsageError(secret ? 'Give each secret on its own line, as name=value' : 'Give a setting as --config name=value');
    if (!secret && SECRET_SETTING.test(name)) {
      throw new UsageError(`${name} is a secret and never goes in an argument. Send "${name}=value" with --secrets-stdin`);
    }
    if (name === 'port') {
      if (!/^\d+$/.test(value)) throw new UsageError('port is a whole number');
      return [name, Number(value)];
    }
    return [name, name === 'secure' ? value === 'true' : value];
  }));
}

const all = async (context: Context) => (await context.api.get<any[]>('/email-providers')).data;

const list: Command = {
  name: 'email list',
  summary: 'List the email providers',
  async run(context) {
    const data = await all(context);
    const use = (p: any) => [p.isDefault && 'default', p.isFallback && 'fallback'].filter(Boolean);
    context.print(data, () => table(['NAME', 'SERVICE', 'FROM', 'USE', 'STATUS'],
      data.map((p) => [p.name, p.provider, p.fromEmail, use(p), p.enabled ? 'on' : 'off']), 'There are no email providers.'));
  },
};

const set: Command = {
  name: 'email set',
  args: ['NAME'],
  summary: 'Add an email provider, or change the one with this name',
  details: `What you leave out stays as it is. Secrets go through stdin, one name=value on each line:

  echo "apiKey=$KEY" | authctl email set main --service resend --from-email hi@example.com --default --secrets-stdin
  authctl email set main --from-name "My App"

Most services need apiKey. mailgun also takes domain and region, cloudflare takes accountId and apiToken,
mailjet also takes secretKey, and smtp takes host, port, secure, username and password.`,
  flags: {
    service: { value: 'NAME', choices: EMAIL_SERVICES, help: `One of ${EMAIL_SERVICES.join(', ')}` },
    'from-email': { value: 'EMAIL', help: 'The sender address' },
    'from-name': { value: 'NAME', help: 'The sender name' },
    config: { value: 'NAME=VALUE', multiple: true, help: 'A setting that is no secret. Repeat for more' },
    'secrets-stdin': { help: 'Read secrets from stdin, one name=value on each line' },
    default: { help: 'Send every email through this one' },
    fallback: { help: 'Use this one when there is no default' },
    enable: { help: 'Turn it on' },
    disable: { help: 'Turn it off and keep its settings' },
  },
  async run(context, name) {
    const open = settings(context.list('config') ?? [], false);
    const secret = context.on('secrets-stdin')
      ? settings((await context.io.stdin()).split(/\r?\n/).filter((line) => line.trim()), true)
      : {};
    const config = { ...open, ...secret };
    const before = (await all(context)).find((p) => p.name === name);
    const service = context.text('service') ?? (before ? undefined
      : context.io.interactive ? await pick(context, 'Service', EMAIL_SERVICES.map((value) => ({ value })))
        : await context.needed('service', 'Service', 'A new email provider'));
    const fromEmail = before ? context.text('from-email') : await context.needed('from-email', 'Sender address', 'A new email provider');

    const change = somethingToChange(given({
      provider: service,
      type: service && (service === 'smtp' ? 'smtp' : 'api'),
      fromEmail,
      fromName: context.text('from-name'),
      // The stored secrets come back masked, and the service puts them back where it sees the mask.
      config: Object.keys(config).length ? { ...(service && service !== before?.provider ? {} : before?.config), ...config } : undefined,
      isDefault: context.on('default') || undefined,
      isFallback: context.on('fallback') || undefined,
      enabled: context.toggle('enable', 'disable'),
    }));
    const { data } = before
      ? await context.api.send('PUT', `/email-providers/${seg(before.id)}`, change)
      : await context.api.send('POST', '/email-providers', { name, config: {}, enabled: true, ...change });
    context.print(data, `${before ? 'Changed' : 'Added'} ${name}.`);
  },
};

const remove: Command = {
  name: 'email remove',
  args: ['NAME'],
  summary: 'Remove an email provider',
  async run(context, name) {
    const provider = (await all(context)).find((p) => p.name === name);
    if (!provider) throw new CliError(`There is no email provider called ${name}`, 404);
    await context.confirm(`This removes ${name} and its settings.${provider.isDefault ? ' Every email goes through it now.' : ''}`);
    await context.api.send('DELETE', `/email-providers/${seg(provider.id)}`);
    context.print({ name, removed: true }, `Removed ${name}.`);
  },
};

export const email = [list, set, remove];
