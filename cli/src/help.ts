import { GLOBAL_FLAGS, type Command, type FlagSpec } from './command.ts';
import { COMMANDS } from './commands/index.ts';

const columns = (rows: Array<[string, string]>) => {
  const width = Math.max(...rows.map(([left]) => left.length));
  return rows.map(([left, right]) => `  ${left.padEnd(width)}  ${right}`).join('\n');
};

const flagRows = (flags: Record<string, FlagSpec>) => columns(Object.entries(flags).map(([name, spec]) => [
  `--${name}${spec.value ? ` ${spec.value}` : ''}`, `${spec.help}${spec.required ? '. Required' : ''}`,
]));

const usageOf = (command: Command) => [command.name, ...(command.args ?? [])].join(' ');

/** The help of everything, or of one group. */
export function overview(group?: string): string {
  const commands = group ? COMMANDS.filter((command) => command.name.startsWith(`${group} `)) : COMMANDS;
  return `Usage: authctl ${group ?? 'COMMAND'} ${group ? 'COMMAND ' : ''}[flags]

${columns(commands.map((command) => [usageOf(command), command.summary]))}

Every command also takes
${flagRows(GLOBAL_FLAGS)}
${group ? '' : `
Set AUTHCTL_TOKEN and AUTHCTL_URL to work without a login.
Exit codes: 0 done, 1 refused or failed, 2 wrong usage, 3 a person has to sign in.
`}
See the flags of a command with: authctl ${group ?? 'projects'} ${group ? commands[0].name.split(' ')[1] : 'create'} --help`;
}

export function commandHelp(command: Command): string {
  return [
    `Usage: authctl ${usageOf(command)} [flags]`,
    `${command.summary}.`,
    command.aliases && `Also: ${command.aliases.map((name) => `authctl ${name}`).join(', ')}`,
    command.details,
    command.flags && `Flags\n${flagRows(command.flags)}`,
    `Every command also takes\n${flagRows(GLOBAL_FLAGS)}`,
  ].filter(Boolean).join('\n\n');
}
