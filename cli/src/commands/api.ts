import { DryRun, masked } from '../api.ts';
import type { Command, Context } from '../command.ts';
import { CliError, UsageError } from '../errors.ts';
import { table } from '../format.ts';
import type { Tool } from '../mcp.ts';

/** Asked for on every run, so a tool that is deployed today works in a CLI from last month. */
async function tools(context: Context): Promise<Tool[]> {
  const all: Tool[] = [];
  let cursor: string | undefined;
  do {
    const page: { tools: Tool[]; nextCursor?: string } = await context.api.rpc('tools/list', cursor ? { cursor } : {});
    all.push(...page.tools);
    cursor = page.nextCursor;
  } while (cursor);
  return all;
}

async function find(context: Context, name: string): Promise<Tool> {
  const tool = (await tools(context)).find((each) => each.name === name);
  if (!tool) throw new CliError(`There is no tool ${name}, or this token may not use it. See: authctl api search WORD`, 404);
  return tool;
}

const kind = ({ annotations }: Tool) => (annotations?.readOnlyHint ? 'reads' : annotations?.destructiveHint ? 'removes' : 'writes');
const show = (list: Tool[], none: string) => () => table(['NAME', 'KIND', 'TITLE'], list.map((tool) => [tool.name, kind(tool), tool.title]), none);

const list: Command = {
  name: 'api list',
  summary: 'List everything the service can do for this token',
  details: 'The list comes from the service, so what it learns later is here without an update of authctl.',
  async run(context) {
    const all = await tools(context);
    context.print(all, show(all, 'This token may do nothing.'));
  },
};

const search: Command = {
  name: 'api search',
  args: ['WORD...'],
  questions: { 'WORD...': 'Words to look for' },
  summary: 'Find a tool of the service by words',
  async run(context, ...words) {
    const wanted = words.flatMap((word) => word.toLowerCase().split(/\s+/)).filter(Boolean);
    const found = (await tools(context)).filter((tool) => {
      const text = `${tool.name} ${tool.title} ${tool.description}`.toLowerCase();
      return wanted.every((word) => text.includes(word));
    });
    context.print(found, show(found, 'No tool has these words.'));
  },
};

const showTool: Command = {
  name: 'api show',
  args: ['TOOL'],
  summary: 'Show what a tool does and the fields it takes',
  async run(context, name) {
    const tool = await find(context, name);
    context.print(tool, () => `${tool.name}: ${tool.title}\n\n${tool.description}\n\n${JSON.stringify(tool.inputSchema, null, 2)}`);
  },
};

async function dataOf(context: Context): Promise<Record<string, unknown>> {
  const given = context.text('data');
  const text = given === '-' ? await context.io.stdin() : given;
  if (text === undefined) return {};
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch { /* Told below, without repeating it: it may hold a secret. */ }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new UsageError('--data is one JSON object, such as \'{"projectId":"my_app"}\'');
  return data as Record<string, unknown>;
}

const call: Command = {
  name: 'api call',
  args: ['TOOL'],
  summary: 'Use a tool of the service',
  details: `Give a secret through stdin, so that it stays out of the shell history. In the folder of an app, the projectId
comes from its authctl.json.

  authctl api call get_project --data '{"projectId":"my_app"}'
  authctl api call set_oauth_provider --data - < google.json`,
  flags: { data: { value: 'JSON', help: 'The fields as a JSON object, or - to read them from stdin' } },
  async run(context, name) {
    const data = await dataOf(context);
    const tool = await find(context, name);
    if (tool.inputSchema.required?.includes('projectId') && data.projectId === undefined && kind(tool) !== 'removes') {
      const own = context.ownProject;
      if (own) data.projectId = own;
    }
    if (kind(tool) !== 'reads') {
      if (context.dryRun) throw new DryRun({ method: 'CALL', path: name, body: masked(data) });
      if (kind(tool) === 'removes') await context.confirm(`${tool.title ?? name}: this removes or replaces something for good.`);
    }
    const result = await context.api.rpc<{ content?: Array<{ type: string; text?: string }>; isError?: boolean }>(
      'tools/call', { name, arguments: data },
    );
    const text = (result.content ?? []).map((part) => part.text ?? '').join('\n');
    let answer: any = text;
    try {
      answer = JSON.parse(text);
    } catch { /* Words, then. */ }
    if (result.isError) throw new CliError(typeof answer?.error === 'string' ? answer.error : text || 'The service refused the call');
    context.print(answer, () => (typeof answer === 'string' ? answer : JSON.stringify(answer, null, 2)));
  },
};

export const api = [list, search, showTool, call];
