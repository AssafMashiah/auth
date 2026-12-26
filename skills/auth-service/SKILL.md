---
name: auth-service
description: Adds sign-in to an app through the person's own auth service and its command line, authctl. Use it whenever someone wants login, sign-up, accounts, sessions, password reset, email confirmation, "sign in with Google" or another provider, protected pages, or a logged-in user in any app, even if they do not name the service. Use it too for running that service, such as creating a project, adding or suspending a user, resetting a password, changing an email template, reading the audit log, or finding out why a sign-in fails, and whenever authctl, authctl.json, AUTH_URL or AUTH_PROJECT_ID come up.
---

# Auth service

The person runs one auth service for all of their apps. It holds the users, passwords, sessions, providers and emails.
Your app only calls it. So do not add an auth library, a user table with passwords or code that signs tokens: that work
is done, and a second copy would drift from it.

`authctl` sets the service up and tells you everything about it. It prints JSON when an agent runs it and never waits for
an answer. `authctl commands` lists all commands and flags.

## Start here

1. Run `authctl whoami`.
   - Command not found: install it yourself, as below. Do not hand that to the person.
   - Exit code 3: a person has to sign in, as below.
2. Read the `url` in the answer. People often have a dev service and a production one. Say which one you are about to use,
   and ask when it is not clear. `authctl envs list` shows them, and `--env NAME` picks one.
3. Look for `authctl.json` in the app. When it is there, the app has its project, and commands in this folder use it.

Exit codes are 0 for done, 1 for refused, 2 for a wrong command and 3 for a person who has to sign in.

### Install authctl

Say in one line that you are installing it, then run:

```bash
npm install -g authctl
authctl --version
```

- It needs Node 24 or newer. Check `node --version` first, because npm only warns about an older one. When a version
  manager such as nvm, fnm, mise or Volta is there, install Node 24 with it and leave the default of the person alone.
  Without one, ask before you change their Node.
- `EACCES` means that npm may not write to its global folder. Do not use `sudo`. Run
  `npm install -g --prefix "$HOME/.local" authctl`, and call it as `"$HOME/.local/bin/authctl"` when the shell does not
  find it.
- The same command updates it. Do that when a command in this file is unknown to `authctl`.

### Sign in

The first login on a computer needs the address of the service. Look for `AUTH_URL` or `authctl.json` in the app, and
ask the person when neither has it. Then run this in the background, because it waits up to five minutes:

```bash
authctl login --url https://auth.example.com
```

It opens the browser and prints the same address. The person signs in there and approves, and you run `authctl whoami`
again. Add `--read-only` when you only have to look. For a second service, add a name such as `--env dev`.

On a machine without a browser, the person makes a token in the admin under **API tokens** and sets `AUTHCTL_URL` and
`AUTHCTL_TOKEN` in the environment. A token never goes into the conversation.

## Add sign-in to an app

### 1. Connect the app

Ask for what you cannot find in the code: the address the app will live at, and which providers they want. Email and
password always work. Then show the plan, and run it once they agree:

```bash
authctl setup --name my-app --site-url https://my.app --dry-run
authctl setup --name my-app --site-url https://my.app
```

It creates the project, lets the app's addresses call the service, and writes `authctl.json` and the two variables
`AUTH_URL` and `AUTH_PROJECT_ID`, with the prefix of the framework. Use `--project ID` in place of `--name` for a project
that exists, and `--framework` when it cannot tell. You can run it again at any time.

### 2. Read how this project works

```bash
authctl projects describe
authctl api call get_integration_guide
```

The guide lists every route with its fields, as the service runs today. Trust it over your memory and over this file.

### 3. Write the code

Copy the files from `assets/` into the app rather than writing your own. They are tested against the service and handle
what is easy to get wrong: a refresh token that works once, an outage that must not sign people out, and cookies.

| The app | Copy | Then read |
| --- | --- | --- |
| Has a server: Next.js, Hono, Remix, SvelteKit, Express | `assets/auth-client.ts` and `assets/auth-server.ts` | `references/server-apps.md` |
| Is only a page in the browser, or a native app | `assets/auth-client.ts` | `references/browser-and-native.md` |

Every app needs these pages, in its own style:

- Register, sign in, and "forgot password".
- `/reset-password`, `/confirm-email` and `/confirm-email-change`. The emails link to them with `?token=`.
- A way to sign out.

Three rules hold everywhere:

- **Send passwords from the browser or the phone straight to the service.** It blocks an address after a few failed
  sign-ins. Behind the server of an app all people share one address, so a few typos would lock everybody out.
- **Let the server decide who somebody is.** It asks the service with `GET /me`. A token that was only decoded proves
  nothing. The service knows no roles, so keep those in the app, by user id.
- **Keep API tokens (`aat_...`) and client secrets out of the app.** They manage the service.

A new password needs 8 to 72 characters, with a small letter, a capital letter and a number. Say so on the form.

When `assets/` is not next to this file, the skill was saved without its other files. `authctl` brings them all, in
`"$(npm root -g)/authctl/skills/auth-service"`. With another prefix, look in its `lib/node_modules`.

### 4. Check it

```bash
authctl doctor
```

Fix what it names. Then start the app and go through it as a person would: register, sign out, sign in, open a protected
page signed out. Use a made-up address, and on a production service ask before you create a test user. Tell the person
which parts you could not try, such as a provider that wants their own account.

## Add a provider

Only the person can make the OAuth client, and only they should see its secret.

1. Run `authctl projects describe` and take the redirect URLs from it.
2. Ask the person to make a client and to allow those redirect URLs. Google is at
   <https://console.cloud.google.com/auth/clients>, GitHub at <https://github.com/settings/developers>, and Microsoft at
   <https://entra.microsoft.com/>.
3. Give them this command to run in their own terminal. It asks for the secret without showing it:

   ```bash
   authctl providers set google --project my_app --client-id CLIENT_ID
   ```

4. Add the button to the sign-in page, as the reference for the app shows.
5. They can try it with `authctl test login --provider google --project my_app`. It opens a browser and needs
   `http://localhost:8976/callback` among the redirect URLs at the provider.

Do not ask for the secret in the conversation, and do not write it to a file.

## Look after a project

A user is an id or an email address.

| They want | Run |
| --- | --- |
| Find somebody | `authctl users list --search dana` |
| A password reset | `authctl users reset-password dana@example.com` |
| The confirmation email again | `authctl users resend-verification dana@example.com` |
| Somebody out, for now | `authctl users suspend dana@example.com --reason "Asked to pause"` |
| Somebody back in | `authctl users restore dana@example.com` |
| To see an email before it changes | `authctl templates get welcome` |
| A new text in an email | `authctl templates set welcome --subject "Welcome" --html welcome.html` |
| To see that email arrive | `authctl test email welcome` |
| Another address for the app | `authctl projects update my_app --add-web-origin https://www.my.app --add-redirect-url https://www.my.app/auth/callback` |
| What happened | `authctl logs list --project my_app --limit 20` |

Outside the folder of the app, add `--project ID`. For a user that is made by hand, the person runs
`authctl users create --email dana@example.com --project my_app` and types the password themselves.

Anything without a command of its own is in `authctl api search WORDS`. `authctl api show TOOL` lists the fields.

## Changes

These are real people's accounts, often in production.

- Run a change with `--dry-run` first when you are not sure what it touches.
- Ask before you delete, suspend, remove a provider or replace a list, and name what goes. Without a person a delete stops
  and asks for `--yes`. Add it only after they agreed to that one.
- `--redirect-url` and `--web-origin` replace the whole list. The `--add-` and `--remove-` flags keep the rest.
- Ending tokens, managing admins and showing a JWT secret happen in the admin: `authctl open` prints its address.

## When a sign-in fails

Start with `authctl doctor`, then `authctl logs list --project my_app --limit 20`.

| What you see | What it is |
| --- | --- |
| A CORS error in the browser | The address of the app is missing: `authctl projects update my_app --add-web-origin URL` |
| `Redirect URI is not allowed` | The address has to match to the letter: `authctl projects update my_app --add-redirect-url URL` |
| `redirect_uri_mismatch` on a page of Google | The same address is missing from the client at Google |
| `Invalid or expired OAuth state` | Another browser, more than ten minutes, or a page that was loaded twice |
| `Rate limit exceeded` | Too many failed tries. If it hits everybody, the app sends passwords through its server |
| `Password authentication not set up` | The account came in with a provider. They can use it, or reset the password to add one |
| People are signed out after an hour | The app does not keep both tokens that a refresh returns |

<!-- markdownlint-configure-file {"MD013": {"line_length": 120, "tables": false, "code_blocks": false}} -->
