import { DryRun } from './api.ts';
import { complete } from './ask.ts';
import { Context, GLOBAL_FLAGS, parse } from './command.ts';
import { COMMANDS } from './commands/index.ts';
import { CliError, SignInError, UsageError } from './errors.ts';
import { plain } from './format.ts';
import { commandHelp, overview } from './help.ts';
import type { Io } from './io.ts';
import { version } from './version.ts';

const AGENTS = ['AI_AGENT', 'CLAUDECODE', 'CURSOR_AGENT', 'CODEX_THREAD_ID', 'CODEX_SANDBOX', 'GEMINI_CLI', 'OPENCODE'];

/** Whether an agent runs this. It gets JSON and no questions. AUTHCTL_AGENT decides when the guess is wrong. */
function forAgent(argv: string[], { env }: Io): boolean {
  if (argv.includes('--agent')) return true;
  return env.AUTHCTL_AGENT ? env.AUTHCTL_AGENT !== '0' : AGENTS.some((name) => env[name]);
}

/** Split off the global flags that come before the command. */
function leadingFlags(argv: string[]): [string[], string[]] {
  let end = 0;
  while (argv[end]?.startsWith('--')) {
    const takesValue = GLOBAL_FLAGS[argv[end].slice(2)]?.value;
    end += takesValue ? 2 : 1;
  }
  return [argv.slice(0, end), argv.slice(end)];
}

async function dispatch(argv: string[], io: Io): Promise<void> {
  const [before, rest] = leadingFlags(argv);
  const wantsHelp = argv.includes('--help');
  if (argv.length === 1 && argv[0] === '--version') {
    io.out(`${version()}\n`);
    return;
  }
  const words = rest.filter((arg) => !arg.startsWith('--'));
  const [first, second] = words;
  if (!first) {
    const unknown = before.find((flag) => flag.startsWith('--') && !GLOBAL_FLAGS[flag.slice(2).split('=')[0]]);
    if (unknown) throw new UsageError(`There is no flag ${unknown.split('=')[0]}`);
    if (!wantsHelp) throw new UsageError(overview());
    io.out(`${overview()}\n`);
    return;
  }

  const called = [first, `${first} ${second}`];
  const command = COMMANDS.find(({ name, aliases = [] }) => [name, ...aliases].some((each) => called.includes(each)));
  if (!command) {
    const isGroup = COMMANDS.some(({ name }) => name.startsWith(`${first} `));
    if (isGroup && !second) {
      if (!wantsHelp) throw new UsageError(overview(first));
      io.out(`${overview(first)}\n`);
      return;
    }
    throw new UsageError(`There is no command "${isGroup ? `${first} ${second}` : first}". See: authctl ${isGroup ? `${first} ` : ''}--help`);
  }

  // The words of the command come first in what is left, wherever the flags are.
  const own = [...rest];
  const usedName = [command.name, ...(command.aliases ?? [])].find((each) => called.includes(each))!;
  for (const word of usedName.split(' ')) own.splice(own.indexOf(word), 1);
  const { values, args } = parse(command, [...before, ...own]);
  if (values.help) {
    io.out(`${commandHelp(command)}\n`);
    return;
  }

  const agent = forAgent(argv, io);
  values.json ||= agent;
  const context = new Context({ ...io, interactive: io.interactive && !agent && !values['no-input'] && !io.env.CI }, values);
  try {
    await complete(command, context, values, args);
    await command.run(context, ...args);
  } catch (error) {
    if (!(error instanceof DryRun)) throw error;
    const { method, path, body } = error.request;
    context.print({ dryRun: true, ...error.request },
      `Would send ${method} ${path}${body === undefined ? '' : `\n${JSON.stringify(body, null, 2)}`}`);
  }
}

/** Run one command. The answer is the exit code: 0 done, 1 refused or failed, 2 wrong usage, 3 sign in first. */
export async function run(argv: string[], io: Io): Promise<number> {
  try {
    await dispatch(argv, io);
    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (argv.includes('--json') || forAgent(argv, io)) {
      const status = error instanceof CliError ? error.status : undefined;
      io.err(`${JSON.stringify({ error: message, ...(status && { status }) })}\n`);
    } else {
      io.err(`${message.split('\n').map((line) => (line ? plain(line) : '')).join('\n')}\n`);
    }
    return error instanceof UsageError ? 2 : error instanceof SignInError ? 3 : 1;
  }
}
