# authctl

The command line of the Auth service. It does what the admin does, from any machine, with flags alone.

## Install

It needs Node 24 or newer:

```bash
npm install -g authctl
```

Run the same command again to update it. `authctl --version` tells which one you have.

To work on the command itself, run `npm install -g ./cli` in the root of a clone of the
[repository](https://github.com/AssafMashiah/auth). It then runs from that folder, so keep the folder where it is.

## Connect an app

In the folder of the app:

```bash
authctl setup
```

It signs you in if needed, recognises Next.js, Vite, Expo, Hono and Node, and asks what it cannot know. Then it shows
every change and waits for your yes. It creates or updates the project, opens the service for the app's web addresses, and
can add sign-in with Google, GitHub or Microsoft. You can run it again at any time: it changes only what is missing.

| File | What it gets |
| --- | --- |
| `authctl.json` | The address of the service and the project id. Other commands in this folder then use that project |
| `.env.local`, or `.env` for a server | `AUTH_URL` and `AUTH_PROJECT_ID`, with the prefix the framework needs |
| `.mcp.json`, or `.cursor/mcp.json` | The service as an MCP server for your coding agent. `--client none` leaves it out |

None of them holds a secret. At the end it prints a prompt that has your coding agent write the sign-in pages.

With flags alone:

```bash
authctl setup --name my-app --site-url https://my.app \
  --provider google --client-id "$GOOGLE_CLIENT_ID" --client-secret-stdin < google-secret.txt
```

## Find what is wrong

```bash
authctl doctor my_app
authctl test login --project my_app --provider google
authctl test email password_reset --project my_app
authctl logs tail --project my_app
```

- `doctor` names each problem with the command that fixes it.
- `test login` does a real sign-in and signs out again. With a provider it needs `http://localhost:8976/callback` as a
  redirect URL. It asks before it adds that to the project and takes it off afterwards. Allow the same address at the
  provider first.
- `test email` goes to your own address, with made-up values.

## Sign in

```bash
authctl login --url https://auth.example.com
```

The browser opens the admin. Sign in there with Google and approve. The command gets a token through a one-time code. On
macOS it goes into the keychain. Elsewhere, or with `AUTHCTL_KEYCHAIN=0`, it is in `~/.config/authctl/config.json`, which
only your user can read. A token from an older version stays in that file until the next `authctl login`.

| You want | Use |
| --- | --- |
| A token that changes nothing | `--read-only` |
| A token for one project | `--project my_app` |
| A shorter or longer life than 90 days | `--days 7` |
| To sign in on a machine without a browser | `--no-browser` |
| A second service, such as dev | `--env dev`, then `authctl use dev` |
| To end the token | `authctl logout` |

## Scripts and agents

Make a token for them and hand it over as a variable. It is printed once.

```bash
authctl tokens create --name agent --project my_app --days 30
```

```bash
export AUTHCTL_URL=https://auth.example.com
export AUTHCTL_TOKEN=aat_...
```

- A person is asked for a value that is missing. A script gets an error that names the flag. `--no-input` and `CI` stop
  the questions too.
- Claude Code, Codex, Cursor and other agents are recognised. They get JSON and no questions. `--agent` forces that, and
  `AUTHCTL_AGENT=0` switches it off.
- `--json` prints the raw data. Errors are JSON on stderr.
- `--dry-run` shows a change without making it.
- `--yes` skips the question before a delete. Without somebody at the keyboard, a delete needs it.
- `authctl commands --json` lists every command with its flags.

| Exit code | Meaning |
| --- | --- |
| 0 | It worked |
| 1 | The service refused or failed, or `doctor` found a problem |
| 2 | The command was wrong |
| 3 | A person has to sign in |

`authctl tokens list` shows every token. To end one, open **API tokens** in the admin.

## Use what has no command yet

`authctl api` asks the service what it can do, so a new feature works without an update of the command line.

```bash
authctl api search provider
authctl api show get_integration_guide
authctl api call get_integration_guide --data '{"projectId":"my_app"}'
```

`authctl mcp add` connects the coding agent of a folder to the same tools. See [docs/MCP.md](https://github.com/AssafMashiah/auth/blob/main/docs/MCP.md).

## Teach your coding agent

```bash
authctl skill add
```

This copies a skill into `~/.claude/skills`. After it, "add login to this app" is enough in any project: Claude Code sets
the project up with `authctl`, copies two tested files into the app and writes the pages. `--here` puts the skill into the
app of this folder, and `--dir PATH` into the skills folder of another agent. Run it again after an update, and
`authctl skill remove` takes it away.

## Change a project

```bash
authctl projects update my_app --add-web-origin https://www.my.app --add-redirect-url https://www.my.app/auth/callback
authctl providers set google --project my_app --client-id "$GOOGLE_CLIENT_ID" --client-secret-stdin < google-secret.txt
authctl templates set welcome --project my_app --subject "Welcome to My App" --html welcome.html
authctl projects describe my_app
```

A web origin is the address of an app that calls the service from the browser. `projects describe` lists the addresses the
app calls, and what is still missing.

## Look after users

A user is an id or an email address.

```bash
authctl users list --project my_app --search dana
authctl users create --project my_app --email dana@example.com --password
authctl users reset-password dana@example.com --project my_app
authctl users suspend dana@example.com --project my_app --reason "Asked to pause"
```

## Secrets

Passwords, client secrets and keys come from a hidden question or from stdin. They are never an argument, so they stay out
of the shell history.

## Everything else

`authctl --help` lists every command, and `authctl COMMAND --help` shows its flags. To complete commands with the Tab key,
add this line to `~/.zshrc` after `compinit`. Bash and fish work too, see `authctl completion --help`.

```bash
source <(authctl completion zsh)
```

Ending another token, adding, changing or removing an admin, and showing a JWT secret need a signed-in browser. Use the
admin for those.

<!-- markdownlint-configure-file {"MD013": {"line_length": 120, "tables": false, "code_blocks": false}} -->

## License

MIT, for `authctl` and the skill.
