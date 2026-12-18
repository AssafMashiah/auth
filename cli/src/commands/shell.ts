import { seg } from '../api.ts';
import { GLOBAL_FLAGS, type Command, type FlagSpec } from '../command.ts';
import { UsageError } from '../errors.ts';
import { CLIENTS, MCP_TOKEN, jsonObject, mcpEntry, mcpPath, withServer, write, type Client } from '../files.ts';
import { table } from '../format.ts';
import { COMMANDS } from './index.ts';

const open: Command = {
  name: 'open',
  args: ['PROJECT?'],
  summary: 'Open the admin in the browser, at a project when there is one',
  async run(context, id) {
    const url = `${context.api.url}/admin/${id ? `projects/${seg(id)}` : ''}`;
    if (context.io.interactive) context.io.open(url);
    context.print({ url }, url);
  },
};

const CLIENT: Record<string, FlagSpec> = { client: { value: 'NAME', choices: CLIENTS, help: 'Which agent: claude or cursor. The default is claude' } };

const mcpAdd: Command = {
  name: 'mcp add',
  summary: 'Connect the coding agent of this folder to the service',
  details: `It writes .mcp.json for Claude Code, or .cursor/mcp.json for Cursor. The file names a variable and holds no
token, so you can commit it.`,
  flags: CLIENT,
  async run(context) {
    const client = (context.text('client') ?? 'claude') as Client;
    const path = mcpPath(context.io.cwd, client);
    const text = withServer(jsonObject(path), mcpEntry(context.api.url, client));
    if (!context.dryRun) write(path, text);
    const token = `authctl tokens create --name ${client}${context.ownProject ? ` --project ${context.ownProject}` : ''}`;
    context.print({ path, token: MCP_TOKEN, ...(context.dryRun && { dryRun: true }) }, `${context.dryRun ? `Would write ${path}:\n${text}` : `Wrote ${path}.`}
The agent reads its token from ${MCP_TOKEN}. Make one, and set it where the agent starts:
  ${token}`);
  },
};

const mcpRemove: Command = {
  name: 'mcp remove',
  summary: 'Take the service out of the config of the coding agent in this folder',
  flags: CLIENT,
  async run(context) {
    const path = mcpPath(context.io.cwd, (context.text('client') ?? 'claude') as Client);
    const config = jsonObject(path);
    const there = Boolean(config.mcpServers?.auth);
    if (there && !context.dryRun) write(path, withServer(config));
    context.print({ path, removed: there && !context.dryRun }, there ? `${context.dryRun ? 'Would take' : 'Took'} the service out of ${path}.` : `The service is not in ${path}.`);
  },
};

const commands: Command = {
  name: 'commands',
  summary: 'List every command with its flags, for an agent to read',
  async run(context) {
    const flags = (specs: Record<string, FlagSpec> = {}) => Object.entries(specs).map(([name, spec]) => ({
      name: `--${name}`, help: spec.help,
      ...(spec.value && { value: spec.value }), ...(spec.required && { required: true }), ...(spec.multiple && { repeat: true }),
      ...(spec.choices && { choices: spec.choices }),
    }));
    context.print(
      COMMANDS.map((command) => ({ name: command.name, summary: command.summary, args: command.args ?? [], flags: flags(command.flags) })),
      () => table(['COMMAND', 'WHAT IT DOES'], COMMANDS.map((command) => [[command.name, ...(command.args ?? [])].join(' '), command.summary]), ''),
    );
  },
};

const SHELLS = ['bash', 'zsh', 'fish'] as const;

function bash(): string {
  const names = COMMANDS.flatMap((command) => [command.name, ...(command.aliases ?? [])].map((name) => ({ name, command })));
  const first = [...new Set(names.map(({ name }) => name.split(' ')[0]))];
  const groups = first.map((group) => [group, names.filter(({ name }) => name.startsWith(`${group} `)).map(({ name }) => name.split(' ')[1])] as const)
    .filter(([, seconds]) => seconds.length);
  const flags = ({ command }: (typeof names)[number]) => Object.keys({ ...command.flags, ...GLOBAL_FLAGS }).map((flag) => `--${flag}`).join(' ');
  return `_authctl() {
  local cur="\${COMP_WORDS[COMP_CWORD]}" words=""
  if [ "$COMP_CWORD" -eq 1 ]; then
    words="${first.join(' ')} --help"
  elif [ "$COMP_CWORD" -eq 2 ] && [ "\${cur#-}" = "$cur" ]; then
    case "\${COMP_WORDS[1]}" in
${groups.map(([group, seconds]) => `      ${group}) words="${seconds.join(' ')}" ;;`).join('\n')}
    esac
  else
    case "\${COMP_WORDS[1]} \${COMP_WORDS[2]}" in
${names.map((each) => `      ${each.name.includes(' ') ? `"${each.name}"` : `"${each.name} "*`}) words="${flags(each)}" ;;`).join('\n')}
    esac
  fi
  COMPREPLY=($(compgen -W "$words" -- "$cur"))
}
`;
}

function fish(): string {
  const quoted = (text: string) => `'${text.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
  return `complete -c authctl -f\n${COMMANDS.flatMap((command) => {
    const [first, second] = command.name.split(' ');
    const there = second ? `__fish_seen_subcommand_from ${first}; and __fish_seen_subcommand_from ${second}` : `__fish_seen_subcommand_from ${first}`;
    return [
      `complete -c authctl -n __fish_use_subcommand -a ${first}${second ? '' : ` -d ${quoted(command.summary)}`}`,
      ...(second ? [`complete -c authctl -n '__fish_seen_subcommand_from ${first}' -a ${second} -d ${quoted(command.summary)}`] : []),
      ...Object.entries({ ...command.flags, ...GLOBAL_FLAGS }).map(([flag, spec]) => `complete -c authctl -n '${there}' -l ${flag}${spec.value ? ' -r' : ''} -d ${quoted(spec.help)}`),
    ];
  }).join('\n')}\n`;
}

const completion: Command = {
  name: 'completion',
  args: ['SHELL'],
  picks: { SHELL: () => SHELLS.map((value) => ({ value })) },
  summary: 'Print the script that completes commands with the Tab key',
  details: `For zsh, add this line to ~/.zshrc after compinit. For bash, to ~/.bashrc:

  source <(authctl completion zsh)
  source <(authctl completion bash)
  authctl completion fish > ~/.config/fish/completions/authctl.fish`,
  async run(context, shell) {
    if (!(SHELLS as readonly string[]).includes(shell)) throw new UsageError(`SHELL is one of ${SHELLS.join(', ')}`);
    // A script for the shell to read, so it is the same for a person and for an agent.
    context.io.out(shell === 'fish' ? fish()
      : `${shell === 'zsh' ? 'autoload -U +X bashcompinit && bashcompinit\n' : ''}${bash()}complete -F _authctl authctl\n`);
  },
};

export const shell = [open, mcpAdd, mcpRemove, commands, completion];
