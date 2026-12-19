import { type Api, seg } from '../api.ts';
import { given, projectChoices, somethingToChange, type Command, type Context, type FlagSpec } from '../command.ts';
import { UsageError } from '../errors.ts';
import { fields, plain, table } from '../format.ts';
import { inspect } from '../problems.ts';

const ENVIRONMENTS = ['development', 'staging', 'production'] as const;

const FIELDS: Record<string, FlagSpec> = {
  name: { value: 'NAME', help: 'The name, 3 to 50 letters, digits, spaces, - or _' },
  description: { value: 'TEXT', help: 'What the project is' },
  'site-url': { value: 'URL', help: 'Where the app lives. Links in emails go there' },
  'redirect-url': { value: 'URL', multiple: true, help: 'Where a provider sign-in may return to. Repeat for more' },
  'web-origin': { value: 'URL', multiple: true, help: 'A web app that may sign people in from the browser. Repeat for more' },
  'jwt-expiry': { value: 'SECONDS', help: 'How long an access token lasts, 60 to 86400' },
  'refresh-expiry': { value: 'SECONDS', help: 'How long a refresh token lasts, 3600 to 2592000' },
};

const fromFlags = (context: Context) => given({
  name: context.text('name'),
  description: context.text('description'),
  siteUrl: context.text('site-url'),
  redirectUrls: context.list('redirect-url'),
  webOrigins: context.list('web-origin'),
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
  ['Web origins', p.webOrigins],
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
  aliases: ['projects show'],
  args: ['PROJECT'],
  picks: { PROJECT: projectChoices },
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
  picks: { PROJECT: projectChoices },
  summary: 'Change a project. What you leave out stays as it is',
  details: 'An empty value clears a field: --site-url "" or --redirect-url "".',
  flags: {
    ...FIELDS,
    'redirect-url': { ...FIELDS['redirect-url'], help: 'Replace the redirect URLs. Repeat for more' },
    'add-redirect-url': { value: 'URL', multiple: true, help: 'Add a redirect URL and keep the others' },
    'remove-redirect-url': { value: 'URL', multiple: true, help: 'Remove a redirect URL and keep the others' },
    'web-origin': { ...FIELDS['web-origin'], help: 'Replace the web origins. Repeat for more' },
    'add-web-origin': { value: 'URL', multiple: true, help: 'Add a web origin and keep the others' },
    'remove-web-origin': { value: 'URL', multiple: true, help: 'Remove a web origin and keep the others' },
    enable: { help: 'Let the app sign people in' },
    disable: { help: 'Refuse every sign-in of the app' },
  },
  async run(context, id) {
    const { description, siteUrl, redirectUrls, webOrigins, ...rest } = fromFlags(context);
    const lists = [
      { field: 'redirectUrls', flag: 'redirect-url', whole: redirectUrls },
      { field: 'webOrigins', flag: 'web-origin', whole: webOrigins },
    ].map((each) => ({ ...each, add: context.list(`add-${each.flag}`), remove: context.list(`remove-${each.flag}`) }))
      .filter(({ whole, add, remove }) => whole || add || remove);
    for (const { flag, whole, add, remove } of lists) {
      if (whole && (add || remove)) {
        throw new UsageError(`--${flag} replaces the list. Give it alone, or use --add-${flag} and --remove-${flag}`);
      }
    }
    const body: Record<string, unknown> = somethingToChange({
      ...rest,
      ...given({
        enabled: context.toggle('enable', 'disable'),
        description: description === undefined ? undefined : description || null,
        siteUrl: siteUrl === undefined ? undefined : siteUrl || null,
      }),
      ...Object.fromEntries(lists.map(({ field, whole }) => [field, whole?.filter(Boolean) ?? []])),
    });
    const before = lists.some(({ whole }) => !whole) ? await getProject(context.api, id) : {};
    for (const { field, whole, add, remove } of lists) {
      const list = whole ? whole.filter(Boolean)
        : [...new Set([...(before[field] ?? []), ...(add ?? [])])].filter((url) => !remove?.includes(url as string));
      body[field] = list.length ? list : null;
    }

    const { data } = await context.api.send('PUT', `/projects/${seg(id)}`, body);
    context.print(data, () => details(data));
  },
};

const remove: Command = {
  name: 'projects delete',
  args: ['PROJECT'],
  picks: { PROJECT: projectChoices },
  neverGuess: true,
  summary: 'Delete a project with all of its users',
  async run(context, id) {
    await context.confirm(`This deletes ${id} and every user in it. There is no way back.`, id);
    await context.api.send('DELETE', `/projects/${seg(id)}`);
    context.print({ id, deleted: true }, `Deleted ${id}.`);
  },
};

const describe: Command = {
  name: 'projects describe',
  args: ['PROJECT'],
  picks: { PROJECT: projectChoices },
  summary: 'Show what an app needs to use the project, and what is still missing',
  async run(context, id) {
    const { api } = context;
    const { project, providers, problems } = await inspect(context, id);
    const redirectUrls: string[] = project.redirectUrls ?? [];
    const base = `${api.url}/api/auth/${project.id}`;
    const missing = problems.map(({ problem, fix, unsure }) => `${problem} ${unsure ? 'Try' : 'Fix'}: ${fix}`);

    const answer = {
      baseUrl: api.url,
      projectId: project.id,
      siteUrl: project.siteUrl,
      redirectUrls,
      webOrigins: project.webOrigins ?? [],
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
