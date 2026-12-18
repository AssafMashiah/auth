import { DryRun } from './api.ts';
import { Context, GLOBAL_FLAGS, parse } from './command.ts';
import { COMMANDS } from './commands/index.ts';
import { CliError, UsageError } from './errors.ts';
import { plain } from './format.ts';
import { commandHelp, overview } from './help.ts';
import type { Io } from './io.ts';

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
  const words = rest.filter((arg) => !arg.startsWith('--'));
  const [first, second] = words;
  if (!first) {
    const unknown = before.find((flag) => flag.startsWith('--') && !GLOBAL_FLAGS[flag.slice(2).split('=')[0]]);
    if (unknown) throw new UsageError(`There is no flag ${unknown.split('=')[0]}`);
    if (!wantsHelp) throw new UsageError(overview());
    io.out(`${overview()}\n`);
    return;
  }

  const command = COMMANDS.find(({ name }) => name === first || name === `${first} ${second}`);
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
  for (const word of command.name.split(' ')) own.splice(own.indexOf(word), 1);
  const { values, args } = parse(command, [...before, ...own]);
  if (values.help) {
    io.out(`${commandHelp(command)}\n`);
    return;
  }

  const context = new Context(io, values);
  try {
    await command.run(context, ...args);
  } catch (error) {
    if (!(error instanceof DryRun)) throw error;
    const { method, path, body } = error.request;
    context.print({ dryRun: true, ...error.request },
      `Would send ${method} ${path}${body === undefined ? '' : `\n${JSON.stringify(body, null, 2)}`}`);
  }
}

/** Run one command. The answer is the exit code: 0 done, 1 refused or failed, 2 wrong usage. */
export async function run(argv: string[], io: Io): Promise<number> {
  try {
    await dispatch(argv, io);
    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (argv.includes('--json')) {
      const status = error instanceof CliError ? error.status : undefined;
      io.err(`${JSON.stringify({ error: message, ...(status && { status }) })}\n`);
    } else {
      io.err(`${message.split('\n').map((line) => (line ? plain(line) : '')).join('\n')}\n`);
    }
    return error instanceof UsageError ? 2 : 1;
  }
}
