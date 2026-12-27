import { join, relative } from 'node:path';
import { seg } from '../api.ts';
import { FRAMEWORKS, detect, scheme, suggestedName, withVariables, type Framework } from '../apps.ts';
import { askText, pick } from '../ask.ts';
import type { Command, Context } from '../command.ts';
import { PROJECT_FILE, projectFile, readConfig } from '../config.ts';
import { CliError, SignInError, UsageError } from '../errors.ts';
import { CLIENTS, MCP_TOKEN, jsonObject, mcpEntry, mcpPath, readIfThere, withServer, write, type Client } from '../files.ts';
import { plain } from '../format.ts';
import { mayCall, originsOf } from '../problems.ts';
import { signIn } from './account.ts';
import { skillPath } from './skill.ts';

/** No project can have this id, because an id has no spaces. */
const NEW = 'Create a new project';
const CONSOLES: Record<string, string> = {
  google: 'https://console.cloud.google.com/auth/clients',
  github: 'https://github.com/settings/developers',
  microsoft: 'https://entra.microsoft.com/',
};

/** One thing that setup is about to do. */
interface Step {
  what: string;
  run(): Promise<void> | void;
}

async function connect(context: Context): Promise<void> {
  try {
    void context.api;
  } catch (error) {
    if (!(error instanceof SignInError) || !context.io.interactive) throw error;
    const file = projectFile(context.io);
    const url = context.text('url') ?? file?.url ?? await askText(context, 'Address of the auth service, such as https://auth.example.com');
    const taken = readConfig(context.io).envs;
    // Another service may have the usual name already. Its token stays.
    const name = context.text('env') ?? (taken.production ? new URL(url).hostname : 'production');
    // The address may come from a file that somebody else wrote, so it is named before the browser opens.
    context.io.err(`You are not signed in to ${plain(url)} yet.\n`);
    const { who } = await signIn(context, name, url, {});
    context.io.err(`Signed in as ${plain(who.admin.email)}.\n\n`);
  }
}

async function frameworkOf(context: Context): Promise<Framework> {
  const named = context.text('framework');
  const found = named ? undefined : detect(context.io.cwd);
  if (found) {
    context.io.interactive && context.io.err(`Found ${found.title} in package.json.\n\n`);
    return found;
  }
  if (!named && !context.io.interactive) throw new UsageError('There is no package.json here, so setup needs --framework');
  const name = named ?? await pick(context, 'What kind of app is this?', FRAMEWORKS.map((each) => ({ value: each.name, label: each.title })));
  return FRAMEWORKS.find((each) => each.name === name)!;
}

/** The project that the app uses, or the name of the one to make. */
async function projectOf(context: Context): Promise<{ project?: any; name: string }> {
  const { api, io } = context;
  const byId = async (id: string) => {
    const { data } = await api.get(`/projects/${seg(id)}`);
    return { project: data, name: data.name };
  };
  const byName = async (name: string) => {
    const project = (await api.get<any[]>('/projects')).data.find((each) => each.name === name);
    return { project, name };
  };

  const [id, name] = [context.text('project'), context.text('name')];
  if (id && name) throw new UsageError('Give --project for one that exists, or --name for a new one, not both');
  if (id) return byId(id);
  if (name) return byName(name);
  if (context.ownProject) return byId(context.ownProject);
  if (!io.interactive) throw new UsageError('setup needs --name for a new project, or --project for one that exists');

  const { data } = await api.get<any[]>('/projects');
  const chosen = await pick(context, 'Which project is this app?', [
    { value: NEW }, ...data.map((each) => ({ value: each.id, label: each.name })),
  ]);
  if (chosen !== NEW) return byId(chosen);
  const suggestion = suggestedName(io.cwd);
  return byName((await io.ask(`Project name [${suggestion}]: `)).trim() || suggestion);
}

/** The sign-in provider to add, with its client. Nothing when the project has it, or nobody wants one. */
async function providerOf(context: Context, existing: any[], superAdmin: boolean, redirectUrls: string[]) {
  const { io } = context;
  let name = context.text('provider');
  if (!name) {
    if (!io.interactive || !superAdmin || existing.length) return undefined;
    if (!/^y(es)?$/i.test((await io.ask('Add sign-in with Google now? [y/N] ')).trim())) return undefined;
    name = 'google';
  }
  if (existing.some((each) => each.providerName === name)) return undefined;
  if (io.interactive) {
    io.err(`\n${name} needs an OAuth client that only you can make:
  1. Open ${CONSOLES[name]}
  2. Make a client for a web application, and allow these redirect URLs:
${redirectUrls.map((url) => `       ${plain(url)}`).join('\n')}\n\n`);
  }
  const clientId = await context.needed('client-id', 'Client id', 'A new provider');
  const clientSecret = context.dryRun ? '' : await context.secret('client-secret', 'Client secret', true);
  if (!clientSecret && !context.dryRun) throw new UsageError('A new provider needs a client secret');
  return { providerName: name, clientId, clientSecret };
}

const promptFor = (url: string, project: string, { prefix }: Framework) => `Add sign-in to this app with the auth service at ${url}, project ${project}.
Use the auth-service skill if you have it. Start with: authctl projects describe ${project} --json
and: authctl api call get_integration_guide --data '{"projectId":"${project}"}'
They list the routes to call, their fields and the pages that the emails link to.
The app reads the address and the project from ${prefix}AUTH_URL and ${prefix}AUTH_PROJECT_ID.
Build the pages to register, sign in, reset a password and confirm an email, and the page /auth/callback for providers.
Check the result with: authctl doctor ${project}`;

const setup: Command = {
  name: 'setup',
  summary: 'Connect the app in this folder to the service, from sign-in to project to config',
  details: `It looks at the app, asks what it cannot know, shows what it will do and then does it. Run it again at any
time: it changes only what is missing.

It writes ${PROJECT_FILE}, the two public variables of the app, and the config of your coding agent. None of them
holds a secret. At the end it prints a prompt that has your agent write the pages.

  authctl setup
  authctl setup --name my-app --site-url https://my.app --provider google --client-id ID --client-secret-stdin < secret.txt`,
  flags: {
    name: { value: 'NAME', help: 'The name of a new project' },
    project: { value: 'ID', help: 'A project that exists' },
    'site-url': { value: 'URL', help: 'Where the app lives. Links in emails go there' },
    'redirect-url': { value: 'URL', multiple: true, help: 'Where a provider sign-in returns to. The default is /auth/callback of the app' },
    provider: { value: 'NAME', choices: ['google', 'github', 'microsoft'], help: 'Add sign-in with google, github or microsoft' },
    'client-id': { value: 'ID', help: 'The client id at the provider' },
    'client-secret-stdin': { help: 'Read the client secret from stdin' },
    framework: { value: 'NAME', choices: FRAMEWORKS.map(({ name }) => name), help: `One of ${FRAMEWORKS.map(({ name }) => name).join(', ')}. Found by itself otherwise` },
    client: { value: 'NAME', choices: [...CLIENTS, 'none'], help: 'The coding agent to connect: claude, cursor or none. The default is claude' },
    url: { value: 'URL', help: 'The address of the service, for the first sign-in' },
  },
  async run(context) {
    const { io } = context;
    await connect(context);
    const { api } = context;
    const framework = await frameworkOf(context);
    const { data: who } = await api.get('/whoami');
    // An admin of a tenant is in charge of the projects of that tenant.
    const superAdmin = who.admin.role === 'super_admin' || (Boolean(who.admin.tenant) && who.admin.role === 'admin');
    if (who.token?.scope === 'read') throw new CliError('This token only reads, and setup makes changes. Run: authctl login');

    const { project, name } = await projectOf(context);
    if (!project && !superAdmin) throw new CliError('Only a super admin can create a project. Ask one for it, then run setup with --project');
    if (context.text('provider') && !superAdmin) throw new CliError('Only a super admin can add a provider');

    // Where the app lives, in production and on this computer.
    const local = `http://localhost:${framework.port}`;
    let siteUrl = context.text('site-url') ?? project?.siteUrl ?? undefined;
    if (!siteUrl && framework.kind !== 'native') {
      siteUrl = (io.interactive && (await io.ask(`Where does the app live? [${local}] `)).trim()) || local;
    }
    if (siteUrl && !URL.canParse(siteUrl)) throw new UsageError(`Not a URL: ${siteUrl}`);

    const had: string[] = project?.redirectUrls ?? [];
    const origins = framework.kind === 'native' ? [] : [...new Set([...originsOf([siteUrl]), local])];
    const own = scheme(io.cwd);
    const wanted = context.list('redirect-url') ?? (framework.kind === 'native'
      ? (own && !had.some((url) => url.startsWith(`${own}:`)) ? [`${own}://auth/callback`] : [])
      : origins.filter((origin) => !originsOf(had).includes(origin)).map((origin) => `${origin}/auth/callback`));
    const redirectUrls = [...new Set([...had, ...wanted])];

    // A server calls the service itself. Only a page in a browser needs to be let in.
    const closed = framework.kind !== 'web' ? []
      : project ? (await Promise.all(origins.map(async (origin) => [origin, await mayCall(context, project.id, origin)] as const)))
        .filter(([, open]) => open === false).map(([origin]) => origin)
        : origins;
    const webOrigins = [...new Set([...(project?.webOrigins ?? []), ...closed])];

    const providers = project && superAdmin ? (await api.get<any[]>(`/projects/${seg(project.id)}/oauth`)).data : [];
    const provider = await providerOf(context, providers, superAdmin, redirectUrls);

    const steps: Step[] = [];
    let id: string = project?.id ?? '';
    const settings = {
      ...(siteUrl && siteUrl !== project?.siteUrl && { siteUrl }),
      ...(redirectUrls.length > had.length && { redirectUrls }),
      ...(closed.length && { webOrigins }),
    };
    const list = Object.entries({ 'site URL': settings.siteUrl, 'redirect URLs': settings.redirectUrls, 'web origins': settings.webOrigins })
      .filter(([, value]) => value).map(([label, value]) => `${label} ${plain(value)}`).join('; ');
    if (!project) {
      steps.push({
        what: `create project ${name}${list ? ` with ${list}` : ''}`,
        run: async () => { id = (await api.send('POST', '/projects', { name, ...settings })).data.id; },
      });
    } else if (Object.keys(settings).length) {
      steps.push({ what: `change project ${project.id}: ${list}`, run: async () => { await api.send('PUT', `/projects/${seg(id)}`, settings); } });
    }

    const file = (path: string, label: string, content: (before: string | undefined) => string) => {
      // The id of a new project is known only once it exists. A name in its place is enough to see whether the file changes.
      const before = readIfThere(path);
      if (id && before === content(before)) return;
      steps.push({ what: `write ${relative(io.cwd, path)}${label}`, run: () => write(path, content(before)) });
    };
    // Written right after the project, so that a run that stops later goes on with the same one.
    const there = projectFile(io);
    if (!(there && there.url === api.url && there.project === id)) {
      file(join(io.cwd, PROJECT_FILE), '', () => `${JSON.stringify({ url: api.url, project: id }, null, 2)}\n`);
    }
    if (provider) {
      steps.push({
        what: `switch on sign-in with ${provider.providerName}`,
        run: async () => { await api.send('POST', `/projects/${seg(id)}/oauth`, provider); },
      });
    }
    file(join(io.cwd, framework.envFile), `: ${framework.prefix}AUTH_URL and ${framework.prefix}AUTH_PROJECT_ID`, (before) => withVariables(before ?? '', {
      [`${framework.prefix}AUTH_URL`]: api.url, [`${framework.prefix}AUTH_PROJECT_ID`]: id,
    }));
    const client = context.text('client') ?? 'claude';
    if (client !== 'none') {
      const path = mcpPath(io.cwd, client as Client);
      const config = jsonObject(path);
      if (!config.mcpServers?.auth) file(path, `: the service for ${client}`, () => withServer(config, mcpEntry(api.url, client as Client)));
    }

    const changes = steps.map(({ what }) => what);
    if (context.dryRun) {
      context.print({ dryRun: true, changes }, changes.length ? `Would\n${changes.map((what) => `  + ${what}`).join('\n')}` : 'Everything is in place.');
      return;
    }
    if (changes.length && io.interactive && !context.on('yes')) {
      io.err(`\nThis will\n${changes.map((what) => `  + ${plain(what)}`).join('\n')}\n`);
      if (!/^(y(es)?)?$/i.test((await io.ask('Go on? [Y/n] ')).trim())) throw new CliError('Nothing was changed');
    }
    for (const step of steps) await step.run();

    const prompt = promptFor(api.url, id, framework);
    context.print({ url: api.url, project: id, framework: framework.name, changes, prompt }, () => `${changes.length ? 'Done.' : 'Everything is in place.'}

Give this to your coding agent to have it write the pages:

${prompt}
${client === 'none' ? '' : `
The agent can also use the service directly. For that it reads a token from ${MCP_TOKEN}:
  authctl tokens create --name ${client} --project ${id}`}${client === 'claude' && readIfThere(skillPath(io.home)) === undefined ? `

Claude Code does this better with the skill. Install it once:
  authctl skill add` : ''}`);
  },
};

export const setupCommands = [setup];
