import { call } from '../api.ts';
import type { Command, Context } from '../command.ts';
import { readConfig, serviceUrl, writeConfig } from '../config.ts';
import { CliError, UsageError } from '../errors.ts';
import { fields, plain, table } from '../format.ts';
import { TOKEN_FLAGS, endToken, requestToken } from '../login.ts';

interface Who {
  admin: { id: string; email: string; displayName: string | null; role: string };
  token: { name: string; scope: string; projectId: string | null; expiresAt: string } | null;
}

const reach = (token: { projectId: string | null }) => token.projectId ?? 'every project';

const login: Command = {
  name: 'login',
  summary: 'Sign in through the browser and keep a token on this computer',
  details: `The browser opens the admin. Sign in there with Google and approve, and the token comes back here.
Each service has a name. The first one is called production.

  authctl login --url https://auth.example.com
  authctl login --url https://auth-dev.example.com --env dev`,
  flags: { url: { value: 'URL', help: 'The address of the service. Needed the first time' }, ...TOKEN_FLAGS },
  async run(context) {
    const { io } = context;
    const config = readConfig(io);
    const name = context.text('env') ?? config.current ?? 'production';
    const before = config.envs[name];
    const address = context.text('url') ?? io.env.AUTHCTL_URL ?? before?.url;
    if (!address) throw new UsageError('login needs --url the first time');
    const url = serviceUrl(address);

    const token = await requestToken(context, url);
    const { data: who } = await call<Who>(io, url, 'GET', '/api/admin/whoami', { token: token.token });
    writeConfig(io, {
      current: config.current ?? name,
      envs: { ...config.envs, [name]: { url, token: token.token } },
    });
    if (before) await endToken(io, before);

    context.print({ env: name, url, ...who }, `Signed in to ${name} (${url}) as ${plain(who.admin.email)}.
The token works for ${reach(token)} until ${token.expiresAt.slice(0, 10)}.`);
  },
};

const logout: Command = {
  name: 'logout',
  summary: 'End the token of this computer and forget it',
  async run(context) {
    const { io } = context;
    const config = readConfig(io);
    const name = context.text('env') ?? config.current;
    const target = name ? config.envs[name] : undefined;
    if (!name || !target) throw new CliError(name ? `You are not signed in to ${name}.` : 'You are not signed in.');
    if (context.dryRun) throw new UsageError('logout has no dry run');

    const ended = await endToken(io, target);
    const { [name]: _gone, ...envs } = config.envs;
    writeConfig(io, { ...(config.current !== name && { current: config.current }), envs });
    if (!ended) {
      throw new CliError(`Forgot the token of ${name}, but ${target.url} did not end it. It works until it expires.`);
    }
    context.print({ env: name }, `Signed out of ${name}.`);
  },
};

const whoami: Command = {
  name: 'whoami',
  summary: 'Show which admin, service and token are in use',
  async run(context) {
    const { data } = await context.api.get<Who>('/whoami');
    const { admin, token } = data;
    context.print({ url: context.api.url, ...data }, () => fields([
      ['Service', context.api.url],
      ['Admin', admin.email],
      ['Role', admin.role],
      ...(token
        ? ([['Token', token.name], ['Scope', token.scope], ['Works for', reach(token)], ['Until', token.expiresAt]] as Array<[string, unknown]>)
        : []),
    ]));
  },
};

const envsList: Command = {
  name: 'envs list',
  summary: 'List the services this computer is signed in to',
  async run(context) {
    const config = readConfig(context.io);
    const rows = Object.keys(config.envs).sort()
      .map((name) => ({ name, url: config.envs[name].url, current: name === config.current }));
    context.print(rows, () => table(['NAME', 'URL', 'IN USE'], rows.map((r) => [r.name, r.url, r.current]), 'You are not signed in anywhere.'));
  },
};

const envsUse: Command = {
  name: 'envs use',
  args: ['NAME'],
  summary: 'Choose the service that commands use without --env',
  async run(context, name) {
    const config = readConfig(context.io);
    if (!config.envs[name]) throw new UsageError(`You are not signed in to ${name}`);
    writeConfig(context.io, { ...config, current: name });
    context.print({ current: name }, `Commands now use ${name} (${config.envs[name].url}).`);
  },
};

const tokensList: Command = {
  name: 'tokens list',
  summary: 'List API tokens: yours, or everybody\'s for a super admin',
  async run(context) {
    const { data } = await context.api.get<any[]>('/tokens');
    const state = (t: any) => (t.revokedAt ? 'ended' : Date.parse(t.expiresAt) < Date.now() ? 'expired' : 'active');
    context.print(data, () => table(
      ['ID', 'NAME', 'SCOPE', 'WORKS FOR', 'STATE', 'UNTIL', 'LAST USED'],
      data.map((t) => [t.id, t.name, t.scope, reach(t), state(t), t.expiresAt.slice(0, 10), t.lastUsedAt?.slice(0, 10)]),
      'There are no tokens.',
    ));
  },
};

const tokensCreate: Command = {
  name: 'tokens create',
  summary: 'Make a token for another machine, a script or an agent',
  details: `An admin approves it in the browser. The token is printed once and not kept here.
Give it to the other side as AUTHCTL_TOKEN, together with AUTHCTL_URL.

  authctl tokens create --name agent --project my_app --days 30`,
  flags: { ...TOKEN_FLAGS, name: { ...TOKEN_FLAGS.name, required: true } },
  async run(context: Context) {
    const token = await requestToken(context, context.api.url);
    context.print(token, token.token);
    if (!context.json) {
      context.io.err(`This token works for ${reach(token)} until ${token.expiresAt.slice(0, 10)}. It is not shown again.\n`);
    }
  },
};

const tokensRevoke: Command = {
  name: 'tokens revoke',
  args: ['TOKEN_ID'],
  summary: 'End a token at once',
  async run(context, id) {
    await context.confirm('Whatever uses this token stops working.');
    await context.api.send('DELETE', `/tokens/${encodeURIComponent(id)}`);
    context.print({ id, revoked: true }, 'The token is ended.');
  },
};

export const account = [login, logout, whoami, envsList, envsUse, tokensList, tokensCreate, tokensRevoke];
