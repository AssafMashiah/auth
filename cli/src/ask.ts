import type { Choice, Command, Context, Values } from './command.ts';
import { UsageError } from './errors.ts';
import { plain } from './format.ts';

const TRIES = 3;

/** Ask for one of several things. The answer is the number, the id or the name. */
export async function pick(context: Context, question: string, choices: Choice[]): Promise<string> {
  if (choices.length === 0) throw new UsageError(`${question}: there is nothing to choose from`);
  const width = String(choices.length).length;
  context.io.err(`${choices.map((choice, at) => {
    const label = choice.label && choice.label !== choice.value ? `${plain(choice.label)}  (${plain(choice.value)})` : plain(choice.value);
    return `  ${String(at + 1).padStart(width)}  ${label}`;
  }).join('\n')}\n`);
  for (let left = TRIES; left > 0; left--) {
    const answer = (await context.io.ask(`${question}${question.endsWith('?') ? ' ' : ': '}`)).trim();
    // A name comes first, so that a project called "2" can be chosen by its name.
    const found = choices.find(({ value, label }) => answer !== '' && (answer === value || answer === label))
      ?? (/^\d+$/.test(answer) ? choices[Number(answer) - 1] : undefined);
    if (found) return found.value;
    if (left > 1) context.io.err('Answer with a number or a name from the list.\n');
  }
  throw new UsageError(`${question}: no answer from the list`);
}

/** Ask for a value that cannot be empty. */
export async function askText(context: Context, question: string): Promise<string> {
  for (let left = TRIES; left > 0; left--) {
    const answer = (await context.io.ask(`${question}: `)).trim();
    if (answer) return answer;
  }
  throw new UsageError(`${question}: no answer`);
}

/**
 * Fill in what the command needs and did not get: from authctl.json, or from the person at the terminal.
 * Where nobody can answer, the error names the flag.
 */
export async function complete(command: Command, context: Context, values: Values, args: string[]): Promise<void> {
  const { io } = context;
  const missing = (what: string) => new UsageError(`${command.name} needs ${what}`);

  for (const [name, spec] of Object.entries(command.flags ?? {})) {
    if (!spec.required || values[name]) continue;
    const own = name === 'project' && !command.neverGuess ? context.ownProject : undefined;
    if (own) values[name] = own;
    else if (!io.interactive) throw missing(`--${name}`);
    else if (spec.pick) values[name] = await pick(context, spec.help, await spec.pick(context));
    else if (spec.choices) values[name] = await pick(context, spec.help, spec.choices.map((value) => ({ value })));
    else values[name] = await askText(context, spec.help);
  }

  for (const name of (command.args ?? []).slice(args.length)) {
    const optional = name.endsWith('?');
    const own = name.startsWith('PROJECT') && !command.neverGuess ? context.ownProject : undefined;
    if (own) args.push(own);
    else if (optional) return;
    else if (!io.interactive) throw missing(name);
    else {
      const choices = command.picks?.[name];
      const question = command.questions?.[name] ?? name[0] + name.slice(1).toLowerCase();
      args.push(choices ? await pick(context, question, await choices(context)) : await askText(context, question));
    }
  }
}
