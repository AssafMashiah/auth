import { given, somethingToChange, type Command } from '../command.ts';
import { fields, table } from '../format.ts';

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

const audit: Command = {
  name: 'audit',
  summary: 'Show the latest entries of the audit log',
  flags: {
    project: { value: 'ID', help: 'Only this project' },
    event: { value: 'TYPE', help: 'Only this kind, such as user_login or project_updated' },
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

export const system = [adminsList, settingsGet, settingsSet, audit];
