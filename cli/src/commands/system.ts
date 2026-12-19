import { given, somethingToChange, type Command, type FlagSpec } from '../command.ts';
import { CliError, UsageError } from '../errors.ts';
import { fields, plain, table } from '../format.ts';

const adminsList: Command = {
  name: 'admins list',
  summary: 'List the admins of the service',
  details: 'Adding, changing and removing an admin needs a signed-in browser. Use the Admins page of the admin.',
  async run(context) {
    const { data } = await context.api.get<any[]>('/users');
    context.print(data, () => table(['ID', 'EMAIL', 'NAME', 'ROLE', 'STATUS', 'LAST SIGN-IN'],
      data.map((a) => [a.id, a.email, a.displayName, a.role, a.enabled ? 'enabled' : 'disabled', a.lastLoginAt]), 'There are no admins.'));
  },
};

const show = (settings: any) => fields([['Theme', settings.theme], ['Keep logs', settings.keep_logs]]);

const settingsGet: Command = {
  name: 'settings get',
  summary: 'Show the settings of the service',
  async run(context) {
    const { data } = await context.api.get('/settings');
    context.print(data, () => show(data));
  },
};

const settingsSet: Command = {
  name: 'settings set',
  summary: 'Change the settings of the service',
  flags: {
    theme: { value: 'THEME', choices: ['light', 'dark', 'system'], help: 'How the admin looks: light, dark or system' },
    'keep-logs': { value: 'true|false', choices: ['true', 'false'], help: 'Whether the audit log is kept' },
  },
  async run(context) {
    const keep = context.text('keep-logs');
    const body = somethingToChange(given({ theme: context.text('theme'), keep_logs: keep && keep === 'true' }));
    const { data } = await context.api.send('PUT', '/settings', body);
    context.print(data, () => show(data));
  },
};

/** What happened, in the words of the event: the request of a token, or the named action. */
function detail(log: any): string | undefined {
  const data = typeof log.eventData === 'string' ? JSON.parse(log.eventData) : log.eventData;
  return data?.action === 'api_token_call' ? `${data.method} ${data.path} (${data.tokenName})` : data?.action;
}

const LOG_FILTERS: Record<string, FlagSpec> = {
  project: { value: 'ID', help: 'Only this project' },
  event: { value: 'TYPE', help: 'Only this kind, such as user_login or project_updated' },
};

const logsList: Command = {
  name: 'logs list',
  aliases: ['audit'],
  summary: 'Show the latest entries of the audit log',
  flags: {
    ...LOG_FILTERS,
    limit: { value: 'N', help: 'How many. The default is 50' },
  },
  async run(context) {
    const { data } = await context.api.get<any[]>('/audit-logs', {
      projectId: context.text('project'), eventType: context.text('event'), limit: context.number('limit'),
    });
    context.print(data, () => table(['TIME', 'EVENT', 'RESULT', 'PROJECT', 'USER', 'ADMIN', 'DETAIL'],
      data.map((l) => [l.createdAt, l.eventType, l.eventStatus, l.projectId, l.userId, l.adminUserId, detail(l)]), 'Nothing is logged yet.'));
  },
};

/** The log keeps whole seconds in UTC, written without saying so. */
const asTime = (stored: string) => `${stored.replace(' ', 'T')}Z`;

const PAGE = 200;

const logsTail: Command = {
  name: 'logs tail',
  summary: 'Follow the audit log as things happen. Ctrl+C ends it',
  details: 'It starts with the last ten entries. With --json each entry is one line.',
  flags: { ...LOG_FILTERS, interval: { value: 'SECONDS', help: 'How often to look. The default is 5' } },
  async run(context) {
    const interval = context.number('interval') ?? 5;
    if (interval < 1) throw new UsageError('--interval is 1 or more');
    const filters = { projectId: context.text('project'), eventType: context.text('event') };

    let since: string | undefined;
    let seen = new Set<string>();
    for (;;) {
      try {
        const { data } = await context.api.get<any[]>('/audit-logs', { ...filters, since, limit: since ? PAGE : 10 });
        const fresh = data.filter((entry) => !seen.has(entry.id)).reverse();
        if (since && fresh.length === PAGE) context.io.err('More happened than fits in one look. Some entries are left out.\n');
        for (const log of fresh) {
          context.io.out(`${context.json ? JSON.stringify(log) : [
            log.createdAt, log.eventType, log.eventStatus, log.projectId, log.userId ?? log.adminUserId, detail(log),
          ].map(plain).join('  ')}\n`);
        }
        // The next look starts at the second of the last entry, because more may still happen in it.
        if (data.length) {
          since = asTime(data[0].createdAt);
          seen = new Set(data.filter((entry) => entry.createdAt === data[0].createdAt).map((entry) => entry.id));
        }
        since ??= new Date().toISOString();
      } catch (error) {
        // A moment without the network, or a deploy. Anything else ends it.
        if (!(error instanceof CliError) || (error.status !== undefined && error.status < 500)) throw error;
        context.io.err(`${error.message}. Trying again.\n`);
      }
      await context.io.sleep(interval * 1000);
    }
  },
};

export const system = [adminsList, settingsGet, settingsSet, logsList, logsTail];
