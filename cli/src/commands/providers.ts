import { seg } from '../api.ts';
import { PROJECT, given, somethingToChange, type Command, type Context } from '../command.ts';
import { CliError, UsageError } from '../errors.ts';
import { plain, table } from '../format.ts';
import { getProject } from './projects.ts';

const NAMES = ['google', 'github', 'microsoft', 'apple', 'custom'] as const;

const providerChoices = () => NAMES.map((value) => ({ value }));

const pathOf = (context: Context) => `/projects/${seg(context.text('project')!)}/oauth`;

async function lookUp(context: Context, name: string) {
  if (!(NAMES as readonly string[]).includes(name)) throw new UsageError(`PROVIDER is one of ${NAMES.join(', ')}`);
  const { data } = await context.api.get<any[]>(pathOf(context));
  return data.find((provider) => provider.providerName === name);
}

async function existing(context: Context, name: string) {
  const provider = await lookUp(context, name);
  if (!provider) throw new CliError(`${context.text('project')} has no ${name} provider. Add it with: authctl providers set ${name}`, 404);
  return provider;
}

const list: Command = {
  name: 'providers list',
  summary: 'List the sign-in providers of a project',
  flags: PROJECT,
  async run(context) {
    const { data } = await context.api.get<any[]>(pathOf(context));
    context.print(data, () => table(['NAME', 'STATUS', 'CLIENT ID'],
      data.map((p) => [p.providerName, p.enabled ? 'on' : 'off', p.clientId]), 'There are no providers.'));
  },
};

const set: Command = {
  name: 'providers set',
  args: ['PROVIDER'],
  picks: { PROVIDER: providerChoices },
  summary: 'Add a provider, or change the one that is there',
  details: `PROVIDER is ${NAMES.join(', ')}. The first time it needs the client id and the secret of an OAuth client
that you made with the provider. After that, what you leave out stays as it is.

  authctl providers set google --project my_app --client-id "$ID" --client-secret-stdin < secret.txt`,
  flags: {
    ...PROJECT,
    'client-id': { value: 'ID', help: 'The client id' },
    'client-secret-stdin': { help: 'Read the client secret from stdin. A new provider asks for it otherwise' },
    audience: { value: 'ID', multiple: true, help: 'Another client id whose tokens count, such as the one of an iOS app. Repeat for more' },
    scope: { value: 'SCOPE', multiple: true, help: 'What to ask the provider for. Repeat for more' },
    'authorization-url': { value: 'URL', help: 'Where the sign-in starts. For custom, or one Microsoft tenant' },
    'token-url': { value: 'URL', help: 'Where a code becomes a token' },
    'user-info-url': { value: 'URL', help: 'Where the profile is' },
  },
  async run(context, name) {
    const before = await lookUp(context, name);
    const clientId = before ? context.text('client-id') : await context.needed('client-id', 'Client id', 'A new provider');
    const clientSecret = await context.secret('client-secret', 'Client secret', !before);
    if (!before && !clientSecret) throw new UsageError('A new provider needs a client secret');

    const audiences = context.list('audience');
    const body = given({
      clientId,
      clientSecret,
      scopes: context.list('scope'),
      authorizationUrl: context.text('authorization-url'),
      tokenUrl: context.text('token-url'),
      userInfoUrl: context.text('user-info-url'),
      additionalConfig: audiences && { ...JSON.parse(before?.additionalConfig || '{}'), audiences },
    });
    const { data } = before
      ? await context.api.send('PUT', `${pathOf(context)}/${seg(before.id)}`, somethingToChange(body))
      : await context.api.send('POST', pathOf(context), { providerName: name, ...body });

    const { redirectUrls } = await getProject(context.api, context.text('project')!);
    context.print(data, () => `${name} is ${data.enabled ? 'on' : 'off'} for ${context.text('project')}.\n${
      redirectUrls?.length
        ? `The OAuth client at the provider has to allow these redirect URLs:\n${redirectUrls.map((url: string) => `  ${plain(url)}`).join('\n')}`
        : `The project has no redirect URL yet. Add one with: authctl projects update ${context.text('project')} --add-redirect-url URL`}`);
  },
};

const turn = (enabled: boolean) => async (context: Context, name: string) => {
  const provider = await existing(context, name);
  const { data } = await context.api.send('PUT', `${pathOf(context)}/${seg(provider.id)}`, { enabled });
  context.print(data, `${name} is ${enabled ? 'on' : 'off'} for ${context.text('project')}.`);
};

const enable: Command = {
  name: 'providers enable', args: ['PROVIDER'], picks: { PROVIDER: providerChoices }, summary: 'Turn a provider on', flags: PROJECT, run: turn(true),
};

const disable: Command = {
  name: 'providers disable', args: ['PROVIDER'], picks: { PROVIDER: providerChoices }, summary: 'Turn a provider off and keep its settings', flags: PROJECT, run: turn(false),
};

const remove: Command = {
  name: 'providers remove',
  args: ['PROVIDER'],
  picks: { PROVIDER: providerChoices },
  summary: 'Remove a provider with its client id and secret',
  flags: PROJECT,
  async run(context, name) {
    const provider = await existing(context, name);
    await context.confirm(`Users of ${context.text('project')} can no longer sign in with ${name}.`);
    await context.api.send('DELETE', `${pathOf(context)}/${seg(provider.id)}`);
    context.print({ provider: name, removed: true }, `Removed ${name} from ${context.text('project')}.`);
  },
};

export const providers = [list, set, enable, disable, remove];
