import { readFileSync } from 'node:fs';
import { seg } from '../api.ts';
import { PROJECT as REQUIRED_PROJECT, given, somethingToChange, type Command, type Context, type FlagSpec } from '../command.ts';
import { CliError, UsageError } from '../errors.ts';
import { fields, table } from '../format.ts';

export const TEMPLATE_TYPES = [
  'welcome', 'confirmation', 'password_reset', 'magic_link', 'email_change', 'otp', 'invite',
  'followup_member', 'followup_other',
  'email_changed', 'address_changed', 'password_changed', 'sessions_ended', 'account_deleted',
] as const;

export const templateChoices = () => TEMPLATE_TYPES.map((value) => ({ value }));

const PROJECT: Record<string, FlagSpec> = {
  project: { value: 'ID', help: 'The version of this project. Without it, the default of every project' },
};

const ofProject = (project: string) => `/projects/${seg(project)}/email-templates`;

/** The templates in use. With a project, its own ones stand in for the defaults. */
async function inUse(context: Context): Promise<any[]> {
  const project = context.text('project');
  const own = project ? (await context.api.get<any[]>(ofProject(project))).data : [];
  // A token for one project may not read the defaults. Its own templates are still worth showing.
  const defaults = await context.api.get<any[]>('/email-templates').then(
    ({ data }) => data,
    (error) => {
      if (project && error instanceof CliError && error.status === 403) return [];
      throw error;
    },
  );
  const order = (t: any) => (TEMPLATE_TYPES as readonly string[]).indexOf(t.type);
  return [...own, ...defaults.filter((t) => !own.some((o) => o.type === t.type))].sort((a, b) => order(a) - order(b));
}

function checked(type: string): string {
  if (!(TEMPLATE_TYPES as readonly string[]).includes(type)) {
    throw new UsageError(`TYPE is one of ${TEMPLATE_TYPES.join(', ')}`);
  }
  return type;
}

const whose = (context: Context) => context.text('project') ?? 'every project without its own version';

const list: Command = {
  name: 'templates list',
  summary: 'List the email templates',
  flags: PROJECT,
  async run(context) {
    const project = context.text('project');
    const data = (await inUse(context)).map((t) => (project ? { ...t, own: t.projectId !== null } : t));
    context.print(data, () => table(
      ['TYPE', 'SUBJECT', ...(project ? ['VERSION'] : []), 'UPDATED'],
      data.map((t) => [t.type, t.subject, ...(project ? [t.own ? 'own' : 'default'] : []), t.updatedAt]),
      'There are no templates.',
    ));
  },
};

const get: Command = {
  name: 'templates get',
  aliases: ['templates show'],
  args: ['TYPE'],
  picks: { TYPE: templateChoices },
  summary: 'Show an email template',
  details: `  authctl templates get welcome --part html > welcome.html`,
  flags: { ...PROJECT, part: { value: 'PART', choices: ['subject', 'html', 'text'], help: 'Print only this: subject, html or text' } },
  async run(context, type) {
    checked(type);
    const template = (await inUse(context)).find((t) => t.type === type);
    if (!template) throw new CliError(`There is no ${type} template`, 404);
    const part = context.text('part');
    if (part) {
      const text = { subject: template.subject, html: template.bodyHtml, text: template.bodyText ?? '' }[part]!;
      context.print(text, text);
      return;
    }
    context.print(template, () => `${fields([
      ['Type', template.type], ['Used by', template.projectId ?? 'every project without its own version'],
      ['Subject', template.subject], ['Updated', template.updatedAt],
    ])}\n\n${template.bodyHtml}${template.bodyText ? `\n\n${template.bodyText}` : ''}`);
  },
};

async function fileOrStdin(context: Context, flag: string): Promise<string | undefined> {
  const path = context.text(flag);
  if (path === undefined) return undefined;
  if (path === '-') return context.io.stdin();
  try {
    return readFileSync(path, 'utf8');
  } catch {
    throw new UsageError(`Could not read ${path}`);
  }
}

const set: Command = {
  name: 'templates set',
  args: ['TYPE'],
  picks: { TYPE: templateChoices },
  summary: 'Change an email template. What you leave out stays as it is',
  details: `A project that had no version of its own gets one, filled in from the default.

  authctl templates set welcome --project my_app --subject "Welcome to My App" --html welcome.html`,
  flags: {
    ...PROJECT,
    subject: { value: 'TEXT', help: 'The subject' },
    html: { value: 'FILE', help: 'A file with the HTML body, or - for stdin' },
    text: { value: 'FILE', help: 'A file with the plain text body, or - for stdin' },
  },
  async run(context, type) {
    checked(type);
    if (context.text('html') === '-' && context.text('text') === '-') throw new UsageError('Only one file can come from stdin');
    const change = somethingToChange(given({
      subject: context.text('subject'),
      bodyHtml: await fileOrStdin(context, 'html'),
      bodyText: await fileOrStdin(context, 'text'),
    }));
    const before = (await inUse(context)).find((t) => t.type === type);
    const body = {
      subject: change.subject ?? before?.subject,
      bodyHtml: change.bodyHtml ?? before?.bodyHtml,
      bodyText: change.bodyText ?? before?.bodyText ?? undefined,
    };
    if (!body.subject || !body.bodyHtml) throw new UsageError(`There is no ${type} template yet, so it needs --subject and --html`);

    const project = context.text('project');
    const { data } = await context.api.send('PUT', `${project ? ofProject(project) : '/email-templates'}/${type}`, body);
    context.print(data, `Changed ${type} for ${whose(context)}.`);
  },
};

const reset: Command = {
  name: 'templates reset',
  args: ['TYPE'],
  picks: { TYPE: templateChoices },
  summary: 'Drop the version of a project and go back to the default',
  flags: REQUIRED_PROJECT,
  async run(context, type) {
    checked(type);
    const project = context.text('project')!;
    const own = (await context.api.get<any[]>(ofProject(project))).data.find((t) => t.type === type);
    if (!own) throw new CliError(`${project} has no ${type} template of its own`, 404);
    await context.confirm(`This deletes the ${type} template of ${project}.`);
    await context.api.send('DELETE', `${ofProject(project)}/${seg(own.id)}`);
    context.print({ type, project, reset: true }, `${project} uses the default ${type} template again.`);
  },
};

export const templates = [list, get, set, reset];
