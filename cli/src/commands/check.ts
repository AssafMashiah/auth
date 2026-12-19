import { call, seg } from '../api.ts';
import { PROJECT, type Command, type Context } from '../command.ts';
import { CliError, UsageError } from '../errors.ts';
import { plain } from '../format.ts';
import { waitForBrowser } from '../login.ts';
import { inspect } from '../problems.ts';
import { TEMPLATE_TYPES } from './templates.ts';

interface Check {
  name: string;
  ok: boolean;
  detail: string;
  fix?: string;
}

const DAY = 86_400_000;

const doctor: Command = {
  name: 'doctor',
  args: ['PROJECT?'],
  summary: 'Look for what stands in the way of a sign-in, and say how to fix it',
  details: 'It looks at the service, at your own sign-in, and at the project when there is one. It answers 1 when it finds a problem.',
  async run(context, id) {
    const { api, io } = context;
    const checks: Check[] = [];

    await call(io, api.url, 'GET', '/health');
    checks.push({ name: 'service', ok: true, detail: `${api.url} answers` });

    const { data: who } = await api.get('/whoami');
    const until = who.token?.expiresAt as string | undefined;
    const soon = until !== undefined && Date.parse(until) - Date.now() < 7 * DAY;
    checks.push({
      name: 'sign-in',
      ok: !soon,
      detail: `${who.admin.email}, ${who.admin.role}${until ? `, until ${until.slice(0, 10)}` : ''}`,
      ...(soon && { fix: 'authctl login' }),
    });

    if (id) {
      const { project, providers, problems } = await inspect(context, id);
      checks.push(...problems.map((p) => ({ name: p.name, ok: Boolean(p.unsure), detail: p.problem, fix: p.fix })));
      for (const provider of providers ?? []) {
        if (provider.enabled && !provider.hasClientSecret) {
          checks.push({
            name: provider.providerName, ok: false, detail: 'The provider has no client secret.',
            fix: `authctl providers set ${provider.providerName} --project ${project.id} --client-secret-stdin`,
          });
        }
      }
      if (problems.length === 0) checks.push({ name: 'project', ok: true, detail: `${project.id} is ready` });
    }

    const wrong = checks.filter((check) => !check.ok).length;
    context.print({ ok: wrong === 0, checks }, () => checks.map((check) =>
      `${check.ok ? (check.fix ? '?' : '✔') : '✘'} ${check.name}: ${plain(check.detail)}${check.fix ? `\n    ${check.ok ? 'Try' : 'Fix'}: ${plain(check.fix)}` : ''}`).join('\n'));
    if (wrong) throw new CliError(`${wrong} ${wrong === 1 ? 'problem' : 'problems'} found`);
  },
};

const testEmail: Command = {
  name: 'test email',
  args: ['TYPE?'],
  summary: 'Send yourself an email of a project, with made-up values',
  details: 'It goes to the address of the admin who is signed in. TYPE is a template, and welcome when you leave it out.',
  flags: PROJECT,
  async run(context, type = 'welcome') {
    if (!(TEMPLATE_TYPES as readonly string[]).includes(type)) throw new UsageError(`TYPE is one of ${TEMPLATE_TYPES.join(', ')}`);
    const { data } = await context.api.send('POST', `/projects/${seg(context.text('project')!)}/email-templates/${type}/test`);
    context.print(data, () => `Sent ${data.type} to ${plain(data.to)}. Look in the inbox, and in spam.`);
  },
};

interface SignedIn {
  user: { id: string; email: string };
  refreshToken: string;
  accountCreated?: boolean;
}

/** Say who signed in, and end the session. The tokens of the test are never shown. */
async function finish(context: Context, base: string, { user, refreshToken, accountCreated }: SignedIn): Promise<void> {
  await call(context.io, context.api.url, 'POST', `${base}/logout`, { body: { refreshToken } });
  context.print({ ok: true, user: { id: user.id, email: user.email }, ...(accountCreated !== undefined && { accountCreated }) },
    `The sign-in works. ${plain(user.email)} signed in${accountCreated ? ' for the first time, so there is a new user' : ''}, and is signed out again.`);
}

/** The service keeps this address for the test only, and gives the list back as it was. */
async function withRedirectUrl<T>(context: Context, project: string, url: string, work: () => Promise<T>): Promise<T> {
  const path = `/projects/${seg(project)}`;
  const current = async (): Promise<string[]> => (await context.api.get(path)).data.redirectUrls ?? [];
  const before = await current();
  if (before.includes(url)) return work();
  await context.confirm(`The test needs ${url} as a redirect URL of ${project}. It is removed again afterwards. Add it?`);
  await context.api.send('PUT', path, { redirectUrls: [...before, url] });
  context.io.err(`If you stop the test early, take the address off with: authctl projects update ${project} --remove-redirect-url ${url}\n`);
  try {
    return await work();
  } finally {
    const left = (await current()).filter((each) => each !== url);
    await context.api.send('PUT', path, { redirectUrls: left.length ? left : null });
  }
}

async function withProvider(context: Context, project: string, provider: string): Promise<void> {
  const { io, api } = context;
  const port = context.number('port') ?? 8976;
  if (port < 1024 || port > 65_535) throw new UsageError('--port is 1024 to 65535');
  const redirect = `http://localhost:${port}/callback`;
  const base = `/api/auth/${seg(project)}`;

  await withRedirectUrl(context, project, redirect, async () => {
    const start = await io.fetch(`${api.url}${base}/oauth/${seg(provider)}?${new URLSearchParams({ redirect_uri: redirect })}`);
    const answer = (await start.json().catch(() => null)) as any;
    if (!start.ok || !answer?.data?.authUrl) throw new CliError(answer?.error ?? `The service answered ${start.status}`, start.status);
    const { authUrl, state } = answer.data;
    // The service ties the sign-in to one browser with a cookie. Here the CLI stands in for the browser.
    const cookie = start.headers.getSetCookie().map((each) => each.split(';')[0]).join('; ');

    io.err(`The OAuth client at ${provider} has to allow ${redirect} too.\n`);
    const code = await waitForBrowser(io, {
      port,
      address: () => authUrl,
      accept: (query) => {
        if (query.get('state') !== state) return undefined;
        const refused = query.get('error');
        return refused ? { error: `${provider} answered: ${refused}` } : query.get('code') ? { value: query.get('code')! } : undefined;
      },
      ask: `Sign in with ${provider} in your browser.`,
    });

    const query = new URLSearchParams({ code, state, redirect_uri: redirect });
    const done = await io.fetch(`${api.url}${base}/oauth/${seg(provider)}/callback?${query}`, { headers: { Cookie: cookie } });
    const result = (await done.json().catch(() => null)) as any;
    if (!done.ok || !result?.success) throw new CliError(result?.error ?? `The service answered ${done.status}`, done.status);
    await finish(context, base, result.data);
  });
}

const testLogin: Command = {
  name: 'test login',
  summary: 'Try a real sign-in to a project, and sign out again',
  details: `With --email it uses a password. With --provider it opens the browser, and the first sign-in of a person makes a
user in the project, as it would in your app.

  authctl test login --project my_app --provider google
  authctl test login --project my_app --email dana@example.com`,
  flags: {
    ...PROJECT,
    provider: { value: 'NAME', choices: ['google', 'github', 'microsoft', 'custom'], help: 'Sign in with this provider: google, github, microsoft or custom' },
    port: { value: 'PORT', help: 'Where this computer waits for the provider. The default is 8976' },
    email: { value: 'EMAIL', help: 'Sign in with this address and a password' },
    'password-stdin': { help: 'Read the password from stdin. You are asked for it otherwise' },
  },
  async run(context) {
    if (context.dryRun) throw new UsageError('A sign-in has no dry run');
    const project = context.text('project')!;
    const [provider, email] = [context.text('provider'), context.text('email')];
    if (Boolean(provider) === Boolean(email)) throw new UsageError('Give --provider or --email, one of them');
    if (provider) return withProvider(context, project, provider);

    const password = await context.secret('password', 'Password', true);
    const base = `/api/auth/${seg(project)}`;
    const { data } = await call<SignedIn>(context.io, context.api.url, 'POST', `${base}/login`, { body: { email, password } });
    return finish(context, base, data);
  },
};

export const check = [doctor, testEmail, testLogin];
