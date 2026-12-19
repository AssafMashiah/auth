import { type Api, seg } from '../api.ts';
import { PROJECT, given, somethingToChange, type Command, type Context, type FlagSpec } from '../command.ts';
import { CliError } from '../errors.ts';
import { fields, plain, table } from '../format.ts';

const PASSWORD: Record<string, FlagSpec> = {
  password: { help: 'Ask for the password without showing it' },
  'password-stdin': { help: 'Read the password from stdin' },
};

const pathOf = (context: Context) => `/projects/${seg(context.text('project')!)}/users`;

const PAGE = 100;

/** The path of one user. An address is looked up, and only the whole address counts. */
async function userPath(api: Api, users: string, who: string): Promise<string> {
  if (!who.includes('@')) return `${users}/${seg(who)}`;
  for (let offset = 0; ; offset += PAGE) {
    const { data, total = 0 } = await api.get<any[]>(users, { search: who, limit: PAGE, offset });
    const found = data.find((user) => user.email?.toLowerCase() === who.toLowerCase());
    if (found) return `${users}/${seg(found.id)}`;
    if (data.length === 0 || offset + PAGE >= total) throw new CliError(`No user has the address ${who}`, 404);
  }
}

const find = (context: Context, who: string) => userPath(context.api, pathOf(context), who);

/** A list row names its providers, and a detail row also says since when. */
const providerNames = (user: any): string[] =>
  (user.providers ?? []).map((p: any) => (typeof p === 'string' ? p : p.provider));

const details = (u: any) => fields([
  ['ID', u.id],
  ['Email', u.email],
  ['Name', u.displayName],
  ['Status', u.status],
  ['Email verified', Boolean(u.emailVerified)],
  ['Signs in with', providerNames(u)],
  ['Last sign-in', u.lastLoginAt],
  ['Created', u.createdAt],
]);

const list: Command = {
  name: 'users list',
  summary: 'List the users of a project',
  flags: {
    ...PROJECT,
    search: { value: 'TEXT', help: 'Only names and addresses with this text' },
    status: { value: 'STATUS', choices: ['active', 'suspended'], help: 'active or suspended' },
    limit: { value: 'N', help: 'How many. The default is 50' },
    offset: { value: 'N', help: 'How many to skip' },
  },
  async run(context) {
    const { data, total } = await context.api.get<any[]>(pathOf(context), {
      search: context.text('search'), status: context.text('status'),
      limit: context.number('limit') ?? 50, offset: context.number('offset'),
    });
    context.print(data, () => {
      const rows = table(['ID', 'EMAIL', 'NAME', 'STATUS', 'SIGNS IN WITH', 'LAST SIGN-IN'],
        data.map((u) => [u.id, u.email, u.displayName, u.status, providerNames(u), u.lastLoginAt]), 'There are no users.');
      return total !== undefined && total > data.length ? `${rows}\n\n${data.length} of ${total}` : rows;
    });
  },
};

const get: Command = {
  name: 'users get',
  aliases: ['users show'],
  args: ['USER'],
  questions: { USER: 'User, by id or email address' },
  summary: 'Show a user, by id or email address',
  flags: PROJECT,
  async run(context, who) {
    const { data } = await context.api.get(await find(context, who));
    context.print(data, () => details(data));
  },
};

const create: Command = {
  name: 'users create',
  summary: 'Add a user to a project',
  details: `Without a password the user sets one through the reset email.

  authctl users create --project my_app --email dana@example.com --password`,
  flags: {
    ...PROJECT,
    email: { value: 'EMAIL', required: true, help: 'The address' },
    name: { value: 'NAME', help: 'The display name' },
    ...PASSWORD,
  },
  async run(context) {
    const password = await context.secret('password', 'Password', context.on('password'));
    const body = given({ email: context.text('email'), displayName: context.text('name'), password });
    const { data } = await context.api.send('POST', pathOf(context), body);
    context.print(data, () => details(data));
  },
};

const update: Command = {
  name: 'users update',
  args: ['USER'],
  questions: { USER: 'User, by id or email address' },
  summary: 'Change a user. What you leave out stays as it is',
  flags: {
    ...PROJECT,
    email: { value: 'EMAIL', help: 'A new address' },
    name: { value: 'NAME', help: 'A new display name' },
    verified: { help: 'Mark the address as confirmed' },
    unverified: { help: 'Mark the address as not confirmed' },
    ...PASSWORD,
  },
  async run(context, who) {
    const password = await context.secret('password', 'New password', context.on('password'));
    const body = somethingToChange(given({
      email: context.text('email'),
      displayName: context.text('name'),
      emailVerified: context.toggle('verified', 'unverified'),
      password,
    }));
    const { data } = await context.api.send('PUT', await find(context, who), body);
    context.print(data, () => details(data));
  },
};

const setStatus = (status: 'active' | 'suspended') => async (context: Context, who: string) => {
  const body = { status, ...given({ reason: status === 'suspended' ? context.text('reason') : undefined }) };
  const { data } = await context.api.send('PATCH', `${await find(context, who)}/status`, body);
  context.print(data, () => `${plain(data.email)} is ${data.status}.`);
};

const suspend: Command = {
  name: 'users suspend',
  args: ['USER'],
  questions: { USER: 'User, by id or email address' },
  summary: 'Stop a user from signing in',
  flags: { ...PROJECT, reason: { value: 'TEXT', help: 'Why, for the audit log' } },
  run: setStatus('suspended'),
};

const restore: Command = {
  name: 'users restore',
  args: ['USER'],
  questions: { USER: 'User, by id or email address' },
  summary: 'Let a suspended user sign in again',
  flags: PROJECT,
  run: setStatus('active'),
};

const remove: Command = {
  name: 'users delete',
  args: ['USER'],
  questions: { USER: 'User, by id or email address' },
  summary: 'Delete a user',
  flags: PROJECT,
  async run(context, who) {
    const path = await find(context, who);
    await context.confirm(`This deletes ${who} from ${context.text('project')}.`);
    await context.api.send('DELETE', path);
    context.print({ user: who, deleted: true }, `Deleted ${who}.`);
  },
};

const sendEmail = (action: string, done: string) => async (context: Context, who: string) => {
  const { message } = await context.api.send('POST', `${await find(context, who)}/${action}`);
  context.print({ user: who, message: message ?? done }, `${done} to ${who}.`);
};

const resetPassword: Command = {
  name: 'users reset-password',
  args: ['USER'],
  questions: { USER: 'User, by id or email address' },
  summary: 'Send a user the email that sets a new password',
  flags: PROJECT,
  run: sendEmail('reset-password', 'Sent the password email'),
};

const resendVerification: Command = {
  name: 'users resend-verification',
  args: ['USER'],
  questions: { USER: 'User, by id or email address' },
  summary: 'Send a user the confirmation email again',
  flags: PROJECT,
  run: sendEmail('resend-verification', 'Sent the confirmation email'),
};

const importUsers: Command = {
  name: 'users import',
  summary: 'Copy the users of a Supabase project',
  details: `Look first with --preview, which changes nothing. Users that are here already are left alone.

  authctl users import --project my_app --supabase-url https://x.supabase.co --preview`,
  flags: {
    ...PROJECT,
    'supabase-url': { value: 'URL', required: true, help: 'The address of the Supabase project' },
    'service-key-stdin': { help: 'Read the service role key from stdin. You are asked for it otherwise' },
    preview: { help: 'Show how many users there are, and a few of them' },
    'preserve-ids': { help: 'Keep the ids of Supabase' },
    'no-metadata': { help: 'Leave the user metadata behind' },
    'no-oauth': { help: 'Leave the links to Google and other providers behind' },
    'batch-size': { value: 'N', help: 'How many users at a time' },
  },
  async run(context) {
    const path = `/projects/${seg(context.text('project')!)}/import-supabase`;
    const key = await context.secret('service-key', 'Supabase service role key', true);
    const source = { supabaseUrl: context.text('supabase-url'), supabaseServiceKey: key };

    if (context.on('preview')) {
      const { data } = await context.api.ask(`${path}/preview`, source);
      context.print(data, () => `${data.totalCount} users\n\n${table(['EMAIL', 'NAME', 'PASSWORD', 'PROVIDER'],
        data.sampleUsers.map((u: any) => [u.email, u.displayName, u.hasPassword, u.hasOAuth]), 'None to show.')}`);
      return;
    }

    const options = given({
      batchSize: context.number('batch-size'),
      preserveIds: context.on('preserve-ids') || undefined,
      importMetadata: context.on('no-metadata') ? false : undefined,
      preserveOAuth: context.on('no-oauth') ? false : undefined,
    });
    const { data } = await context.api.send('POST', path, { ...source, options });
    context.print(data, () => `${fields([
      ['Users', data.totalUsers], ['Imported', data.imported], ['Skipped', data.skipped], ['Failed', data.failed],
    ])}${data.errors.length ? `\n\n${table(['EMAIL', 'REASON'], data.errors.map((e: any) => [e.email, e.reason]), '')}` : ''}`);
    if (data.failed > 0) throw new CliError(`${data.failed} of ${data.totalUsers} users were not imported`);
  },
};

export const users = [
  list, get, create, update, suspend, restore, remove, resetPassword, resendVerification, importUsers,
];
