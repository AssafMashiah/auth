# authctl

The command line of the Auth service. It does what the admin does, from any machine, with flags alone.

## Install

It needs Node 24 or newer. From the root of this repository:

```bash
npm install -g ./cli
```

The command runs from this folder, so a `git pull` updates it. Keep the folder where it is.

## Sign in

```bash
authctl login --url https://auth.example.com
```

The browser opens the admin. Sign in there with Google and approve. The command gets a token through a one-time code and
keeps it in `~/.config/authctl/config.json`, which only your user can read.

| You want | Use |
| --- | --- |
| A token that changes nothing | `--read-only` |
| A token for one project | `--project my_app` |
| A shorter or longer life than 90 days | `--days 7` |
| To sign in on a machine without a browser | `--no-browser` |
| A second service, such as dev | `--env dev`, then `authctl envs use dev` |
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

- `--json` prints the raw data. Errors are JSON on stderr.
- `--dry-run` shows a change without making it.
- `--yes` skips the question before a delete. Without somebody at the keyboard, a delete needs it.
- The exit code is 0 when it worked, 1 when the service refused or failed, and 2 when the command was wrong.

`authctl tokens list` shows every token. To end one, open **API tokens** in the admin.

## Set up an app

```bash
authctl projects create --name my-app --site-url https://my.app --redirect-url https://my.app/callback
authctl providers set google --project my_app --client-id "$GOOGLE_CLIENT_ID" --client-secret-stdin < google-secret.txt
authctl templates set welcome --project my_app --subject "Welcome to My App" --html welcome.html
authctl projects describe my_app
```

`projects describe` lists the addresses the app calls, and what is still missing.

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

`authctl --help` lists every command, and `authctl COMMAND --help` shows its flags.

Ending another token, adding, changing or removing an admin, and showing a JWT secret need a signed-in browser. Use the
admin for those.

<!-- markdownlint-configure-file {"MD013": {"line_length": 120, "tables": false, "code_blocks": false}} -->
