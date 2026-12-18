import { parseArgs } from 'node:util';
import { Api } from './api.ts';
import { target } from './config.ts';
import { CliError, UsageError } from './errors.ts';
import type { Io } from './io.ts';

export interface FlagSpec {
  help: string;
  /** What stands for the value in the help. A flag without one is on or off. */
  value?: string;
  required?: boolean;
  multiple?: boolean;
  choices?: readonly string[];
}

export interface Command {
  name: string;
  /** Names of the arguments, in order. One that ends with ? may be left out. */
  args?: string[];
  summary: string;
  /** More for the help page: rules and examples. */
  details?: string;
  flags?: Record<string, FlagSpec>;
  run(context: Context, ...args: string[]): Promise<void>;
}

export const GLOBAL_FLAGS: Record<string, FlagSpec> = {
  env: { value: 'NAME', help: 'Which signed-in service to use' },
  json: { help: 'Print the raw data as JSON' },
  'dry-run': { help: 'Show the change without making it' },
  yes: { help: 'Do not ask before a delete' },
  help: { help: 'Show help' },
};

export const PROJECT: Record<string, FlagSpec> = { project: { value: 'ID', required: true, help: 'The project' } };

type Values = Record<string, string | boolean | string[] | undefined>;

/** Read the arguments of one command, or say what is wrong with them. Never repeats a value: it may be a secret. */
export function parse(command: Command, argv: string[]): { values: Values; args: string[] } {
  const specs = { ...GLOBAL_FLAGS, ...command.flags };
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: Object.fromEntries(
        Object.entries(specs).map(([name, spec]) => [
          name,
          { type: spec.value ? ('string' as const) : ('boolean' as const), multiple: spec.multiple ?? false },
        ]),
      ),
    });
  } catch (error) {
    const unknown = argv.map((arg) => /^--([a-z-]+)/.exec(arg)?.[1]).find((name) => name && !specs[name]);
    if (unknown && specs[`${unknown}-stdin`]) {
      throw new UsageError(`A secret never goes in an argument. Use --${unknown}-stdin, or leave it out to be asked.`);
    }
    throw new UsageError(unknown ? `${command.name} has no flag --${unknown}` : (error as Error).message.split('. ')[0]);
  }
  const values = parsed.values as Values;
  const args = parsed.positionals;
  if (values.help) return { values, args };

  const names = command.args ?? [];
  const missing = names.slice(args.length).find((name) => !name.endsWith('?'));
  if (missing) throw new UsageError(`${command.name} needs ${missing}`);
  const secret = Object.keys(specs).find((name) => specs[`${name}-stdin`] && values[name]);
  if (args.length > names.length && secret) {
    throw new UsageError(`A secret never goes in an argument. Use --${secret}-stdin, or --${secret} alone to be asked.`);
  }
  if (args.length > names.length) throw new UsageError(`${command.name} does not take "${args[names.length]}"`);
  for (const [name, spec] of Object.entries(specs)) {
    const value = values[name];
    if (spec.required && !value) throw new UsageError(`${command.name} needs --${name}`);
    if (spec.choices && typeof value === 'string' && !spec.choices.includes(value)) {
      throw new UsageError(`--${name} is one of ${spec.choices.join(', ')}`);
    }
  }
  return { values, args };
}

/** What a command works with: its flags, the service and the terminal. */
export class Context {
  readonly io: Io;
  readonly json: boolean;
  readonly dryRun: boolean;
  private readonly values: Values;
  private connected?: Api;

  constructor(io: Io, values: Values) {
    this.io = io;
    this.values = values;
    this.json = values.json === true;
    this.dryRun = values['dry-run'] === true;
  }

  /** The service. Looked up at the first use, so that a mistake in the flags is told first. */
  get api(): Api {
    return (this.connected ??= new Api(this.io, target(this.io, this.text('env')), this.dryRun));
  }

  text(flag: string): string | undefined {
    return this.values[flag] as string | undefined;
  }

  on(flag: string): boolean {
    return this.values[flag] === true;
  }

  list(flag: string): string[] | undefined {
    return this.values[flag] as string[] | undefined;
  }

  number(flag: string): number | undefined {
    const value = this.text(flag);
    if (value === undefined) return undefined;
    if (!/^\d+$/.test(value)) throw new UsageError(`--${flag} is a whole number`);
    return Number(value);
  }

  /** Two flags for one setting: true, false, or undefined when neither was given. */
  toggle(yes: string, no: string): boolean | undefined {
    if (this.on(yes) && this.on(no)) throw new UsageError(`Give --${yes} or --${no}, not both`);
    return this.on(yes) ? true : this.on(no) ? false : undefined;
  }

  /** A secret from stdin or from a hidden question, whichever was asked for. */
  async secret(flag: string, question: string, ask: boolean): Promise<string | undefined> {
    if (this.on(`${flag}-stdin`)) {
      const value = (await this.io.stdin()).replace(/\r?\n$/, '');
      if (!value) throw new UsageError(`--${flag}-stdin got nothing`);
      return value;
    }
    if (!ask) return undefined;
    if (!this.io.interactive) throw new UsageError(`Give it with --${flag}-stdin`);
    return (await this.io.ask(`${question}: `, true)) || undefined;
  }

  /** Ask before something is gone for good. `typed` makes the person write the name of it. */
  async confirm(question: string, typed?: string): Promise<void> {
    if (this.on('yes') || this.dryRun) return;
    if (!this.io.interactive) throw new UsageError(`${question} Add --yes to go on.`);
    const answer = await this.io.ask(typed ? `${question} Type ${typed} to go on: ` : `${question} [y/N] `);
    if (typed ? answer.trim() !== typed : !/^y(es)?$/i.test(answer.trim())) throw new CliError('Nothing was changed');
  }

  /** The answer of the command: JSON for a program, words for a person. */
  print(data: unknown, words: string | (() => string)): void {
    this.io.out(`${this.json ? JSON.stringify(data, null, 2) : typeof words === 'string' ? words : words()}\n`);
  }
}

/** The fields that were given. */
export const given = <T extends object>(fields: T): Partial<T> =>
  Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)) as Partial<T>;

export function somethingToChange<T extends object>(fields: T): T {
  if (Object.keys(fields).length === 0) throw new UsageError('Nothing to change. Give at least one flag, see --help');
  return fields;
}
