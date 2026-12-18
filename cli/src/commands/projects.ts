import { type Api, seg } from '../api.ts';
import { given, somethingToChange, type Command, type Context, type FlagSpec } from '../command.ts';
import { CliError, UsageError } from '../errors.ts';
import { fields, plain, table } from '../format.ts';

const ENVIRONMENTS = ['development', 'staging', 'production'] as const;

const FIELDS: Record<string, FlagSpec> = {
  name: { value: 'NAME', help: 'The name, 3 to 50 letters, digits, spaces, - or _' },
  description: { value: 'TEXT', help: 'What the project is' },
  'site-url': { value: 'URL', help: 'Where the app lives. Links in emails go there' },
  'redirect-url': { value: 'URL', multiple: true, help: 'Where a provider sign-in may return to. Repeat for more' },
  'jwt-expiry': { value: 'SECONDS', help: 'How long an access token lasts, 60 to 86400' },
  'refresh-expiry': { value: 'SECONDS', help: 'How long a refresh token lasts, 3600 to 2592000' },
};

const fromFlags = (context: Context) => given({
  name: context.text('name'),
  description: context.text('description'),
  siteUrl: context.text('site-url'),
  redirectUrls: context.list('redirect-url'),
  jwtExpirySeconds: context.number('jwt-expiry'),
  refreshTokenExpirySeconds: context.number('refresh-expiry'),
});

export const getProject = async (api: Api, id: string) => (await api.get(`/projects/${seg(id)}`)).data;

const status = (project: any) => (project.enabled ? 'enabled' : 'disabled');

const details = (p: any) => fields([
  ['ID', p.id],
  ['Name', p.name],
  ['Description', p.description],
  ['Environment', p.environment],
  ['Status', status(p)],
  ['Site URL', p.siteUrl],
  ['Redirect URLs', p.redirectUrls],
  ['Access token', `${p.jwtExpirySeconds} s`],
  ['Refresh token', `${p.refreshTokenExpirySeconds} s`],
]);

const list: Command = {
  name: 'projects list',
  summary: 'List the projects',
  flags: {
    environment: { value: 'NAME', choices: ENVIRONMENTS, help: 'Only this environment' },
    search: { value: 'TEXT', help: 'Only names with this text' },
  },
  async run(context) {
    const { data } = await context.api.get<any[]>('/projects', {
      environment: context.text('environment'), search: context.text('search'),
    });
    context.print(data, () => table(['ID', 'NAME', 'ENVIRONMENT', 'STATUS'],
      data.map((p) => [p.id, p.name, p.environment, status(p)]), 'There are no projects.'));
  },
};

const get: Command = {
  name: 'projects get',
  args: ['PROJECT'],
  summary: 'Show a project',
  async run(context, id) {
    const project = await getProject(context.api, id);
    context.print(project, () => details(project));
  },
};

const create: Command = {
  name: 'projects create',
  summary: 'Create a project',
  details: '  authctl projects create --name my-app --site-url https://my.app --redirect-url https://my.app/callback',
  flags: {
    ...FIELDS,
    name: { ...FIELDS.name, required: true },
    environment: { value: 'NAME', choices: ENVIRONMENTS, help: 'development, staging or production' },
  },
  async run(context) {
    const body = { ...fromFlags(context), ...given({ environment: context.text('environment') }) };
    const { data } = await context.api.send('POST', '/projects', body);
    context.print(data, () => details(data));
  },
};

const update: Command = {
  name: 'projects update',
  args: ['PROJECT'],
  summary: 'Change a project. What you leave out stays as it is',
  details: 'An empty value clears a field: --site-url "" or --redirect-url "".',
  flags: {
    ...FIELDS,
    'redirect-url': { ...FIELDS['redirect-url'], help: 'Replace the redirect URLs. Repeat for more' },
    'add-redirect-url': { value: 'URL', multiple: true, help: 'Add a redirect URL and keep the others' },
    'remove-redirect-url': { value: 'URL', multiple: true, help: 'Remove a redirect URL and keep the others' },
    enable: { help: 'Let the app sign people in' },
    disable: { help: 'Refuse every sign-in of the app' },
  },
  async run(context, id) {
    const { description, siteUrl, redirectUrls, ...rest } = fromFlags(context);
    const [add, remove] = [context.list('add-redirect-url'), context.list('remove-redirect-url')];
    if (redirectUrls && (add || remove)) {
      throw new UsageError('--redirect-url replaces the list. Give it alone, or use --add-redirect-url and --remove-redirect-url');
    }
    const body: Record<string, unknown> = somethingToChange({
      ...rest,
      ...given({
        enabled: context.toggle('enable', 'disable'),
        description: description === undefined ? undefined : description || null,
        siteUrl: siteUrl === undefined ? undefined : siteUrl || null,
        redirectUrls: redirectUrls ? redirectUrls.filter(Boolean) : add || remove ? [] : undefined,
      }),
    });
    if (add || remove) {
      const now: string[] = (await getProject(context.api, id)).redirectUrls ?? [];
      body.redirectUrls = [...new Set([...now, ...(add ?? [])])].filter((url) => !remove?.includes(url));
    }
    if (Array.isArray(body.redirectUrls) && body.redirectUrls.length === 0) body.redirectUrls = null;

    const { data } = await context.api.send('PUT', `/projects/${seg(id)}`, body);
    context.print(data, () => details(data));
  },
};

const remove: Command = {
  name: 'projects delete',
  args: ['PROJECT'],
  summary: 'Delete a project with all of its users',
  async run(context, id) {
    await context.confirm(`This deletes ${id} and every user in it. There is no way back.`, id);
    await context.api.send('DELETE', `/projects/${seg(id)}`);
    context.print({ id, deleted: true }, `Deleted ${id}.`);
  },
};

/** The answer, or nothing when this token may not ask. */
const ifAllowed = <T>(answer: Promise<{ data: T }>): Promise<T | undefined> =>
  answer.then(({ data }) => data, (error) => {
    if (error instanceof CliError && error.status === 403) return undefined;
    throw error;
  });

/** The web origins of the app. An address with another scheme belongs to a native app, which needs no CORS. */
function webOrigins(urls: string[]): string[] {
  const parsed = urls.flatMap((url) => (URL.canParse(url) ? [new URL(url)] : []));
  return [...new Set(parsed.filter((url) => /^https?:$/.test(url.protocol)).map((url) => url.origin))];
}

const describe: Command = {
  name: 'projects describe',
  args: ['PROJECT'],
  summary: 'Show what an app needs to use the project, and what is still missing',
  async run(context, id) {
    const { api, io } = context;
    const project = await getProject(api, id);
    const providers = await ifAllowed(api.get<any[]>(`/projects/${seg(id)}/oauth`));
    const email = await ifAllowed(api.get<any[]>('/email-providers'));
    const redirectUrls: string[] = project.redirectUrls ?? [];
    const base = `${api.url}/api/auth/${project.id}`;

    const missing: string[] = [];
    if (!project.enabled) missing.push('The project is disabled. Nobody can sign in.');
    if (!project.siteUrl) missing.push('No site URL. The links in emails have no app to go to.');
    if (redirectUrls.length === 0) missing.push('No redirect URL. A sign-in with a provider cannot return to the app.');
    if (email && !email.some((p) => p.enabled && (p.isDefault || p.isFallback))) {
      missing.push('No default email provider. Emails only go out if the service has one built in.');
    }
    for (const origin of webOrigins([project.siteUrl, ...redirectUrls].filter(Boolean))) {
      if (origin === api.url) continue;
      const response = await io.fetch(`${base}/login`, {
        method: 'OPTIONS',
        headers: { Origin: origin, 'Access-Control-Request-Method': 'POST' },
      }).catch(() => undefined);
      if (response && response.headers.get('access-control-allow-origin') !== origin) {
        missing.push(`${origin} may not call the service from a browser. Add it to CLIENT_ORIGINS and deploy the service.`);
      }
    }

    const answer = {
      baseUrl: api.url,
      projectId: project.id,
      siteUrl: project.siteUrl,
      redirectUrls,
      endpoints: {
        register: `POST ${base}/register`,
        login: `POST ${base}/login`,
        refresh: `POST ${base}/refresh`,
        logout: `POST ${base}/logout`,
        me: `GET ${base}/me`,
        forgotPassword: `POST ${base}/forgot-password`,
        resetPassword: `POST ${base}/reset-password`,
      },
      ...(providers && {
        providers: providers.map((p) => ({
          name: p.providerName, enabled: p.enabled, clientId: p.clientId, startUrl: `${base}/oauth/${p.providerName}`,
        })),
      }),
      missing,
    };
    context.print(answer, () => [
      fields([
        ['Service', answer.baseUrl],
        ['Project ID', answer.projectId],
        ['Site URL', answer.siteUrl],
        ['Redirect URLs', answer.redirectUrls],
      ]),
      `Endpoints\n${Object.values(answer.endpoints).map((line) => `  ${line}`).join('\n')}`,
      providers && `Providers\n${answer.providers!.map((p) => `  ${p.name} (${p.enabled ? 'on' : 'off'})  GET ${p.startUrl}`).join('\n') || '  none'}`,
      `Missing\n${missing.map((line) => `  ${plain(line)}`).join('\n') || '  nothing'}`,
    ].filter(Boolean).join('\n\n'));
  },
};

export const projects = [list, get, create, update, remove, describe];
