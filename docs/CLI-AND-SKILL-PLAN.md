# CLI and skill plan

Status: doing

Created 2026-12-17. The agent that implements a phase updates its status line
to `doing`, then `done`, and updates the status above to match.

## Goal

Every admin task in the auth service can be done from a command line with
flags, from any machine, with a proper credential. A skill then teaches Claude
to use that CLI, so a new project can get sign-in, a Google provider, users and
email templates without knowing how the auth service works inside.

The service is live and has live projects. Nothing in this plan may change
what those projects or the admin UI see today, except where a step says so.

## Who does what

| Who | Does |
| --- | --- |
| You | Create credentials at Google, Apple or GitHub, and log the CLI in |
| CLI | Everything inside the auth service |
| Skill | Tells an agent which commands to run, in which order, and what to ask you for |
| Other projects | Call the public `/api/auth/:projectId/*` routes, and nothing else |

## What exists today

- The Worker already has admin routes for projects, users, OAuth providers,
  email providers, email templates, settings, audit logs and admin users. Most
  CLI commands need no new route.
- Adding a Google provider already works through the API. The same record
  serves the web redirect flow and Google ID tokens, and extra client ids, such
  as an iOS one, go in `additionalConfig.audiences`.
- Admin routes accept only the browser session cookie with its CSRF pair. A
  session lasts 30 minutes, which does not suit a terminal or an agent.
- Email templates have nine fixed types: `welcome`, `confirmation`,
  `password_reset`, `magic_link`, `email_change`, `otp`, `invite`,
  `followup_member` and `followup_other`. The database refuses any other type.

### Settings a CLI cannot reach yet

These live in `wrangler.toml` or a Worker secret, so adding a project that
needs one means a deploy.

| Setting | Needed when |
| --- | --- |
| `CLIENT_ORIGINS` | A new web app calls the service from the browser |
| `APPLE_AUDIENCES` and the other `APPLE_*` values | A project uses Sign in with Apple |
| `PROJECT_SENDERS` | A project sends follow-up emails from its own address |
| `SERVICE_TOKENS` | A project's backend uses the service routes |

## Phase 1: credentials and safe responses

Status: done. Live in production since 2026-12-17.

Decided while building:

- Creating a token, managing admins and revealing a JWT secret need a signed-in
  browser session. A leaked token cannot make itself permanent.
- A token that is limited to one project is refused everywhere outside it, and
  it cannot delete the project.
- OAuth providers and project templates are now changed only through their own
  project. Before, any project's path worked with any id.
- Tokens expire after 90 days by default and after a year at most.

### Admin API tokens

- New table `admin_api_tokens`: owner, name, token hash, scope, optional
  project, expiry, last used, revoked. The migration only adds a table.
- `adminAuthMiddleware` also accepts `Authorization: Bearer <token>`. The cookie
  path stays exactly as it is. Token calls skip the CSRF check, because a
  browser never attaches this header on its own.
- Scope is `read` or `write`. A token can never do more than its owner's
  current role, and disabling the owner disables the token.
- A token can be limited to one project. That is the token to give an agent
  that works on one app.
- The token is shown once, at creation. Only its hash is stored, and each write
  records the token id in the audit log.

### Gaps to close

Confirmed by failing tests against the real routes with a local database. They
have not been tried against production.

| Gap | Where | Change |
| --- | --- | --- |
| Project responses include `jwtSecret`, and a `viewer` can read them. The secret is enough to sign a valid token for any user of that project. | `GET /api/admin/projects`, `GET /api/admin/projects/:id` | Leave the secret out. Add a reveal route for `super_admin` and `admin`, with an audit event. |
| Project user and import routes skip the role check, so a `viewer` can create, edit, suspend and delete users. | `/api/admin/projects/:projectId/users*`, `/import-supabase*` | Add `requireRole`. |
| Project update writes the raw body, so an `admin` can set `jwtSecret` or `userTableName`. | `PUT /api/admin/projects/:id` | Use `updateProjectSchema`, which exists and is unused. |
| Creating or updating a user returns `passwordHash`. | `POST` and `PUT` project user routes | Return the same row as the user detail route. |
| Email provider `config` and OAuth `clientSecret` come back in responses. | `/api/admin/email-providers*`, `/oauth*` | Mask them and report only whether each is set. |

Token calls get the safe behavior from the first release. The admin UI copies
`jwtSecret` in `admin/src/pages/ProjectDetail.tsx`, so cookie calls change in
the same release that moves that page to the reveal route.

## Phase 2: Google-only login for the admin manager

Status: done. Live in production since 2026-12-17, and an admin has signed in
with Google there. Passwords are off in production, except for service
accounts. Setup steps are in
[ADMIN-GOOGLE-LOGIN.md](ADMIN-GOOGLE-LOGIN.md).

Decided while building:

- Changing the address of an admin removes the linked Google account.
- `ADMIN_PASSWORD_LOGIN = "off"` holds even when Google is not set up. A broken
  configuration never reopens passwords.
- Editing an admin accepts only address, name, role and enabled. Before, the raw
  body was written to the database.
- Links below `/admin/` open their own page again. They were redirected to `/`
  without their query, which would have broken the return from Google. The
  one-time setup link had the same problem.

Admins sign in to the admin manager with Google, and the password form goes
away. This covers admins only. People who sign in to your apps keep every method
their project offers today.

### Step 1: add Google next to the password

- "Sign in with Google" on the login page uses the authorization code flow with
  state, nonce and PKCE.
- Only an existing, enabled admin gets in. The first sign-in matches the
  verified Google email, then stores the Google account id on that admin. Later
  sign-ins match the id, so a reassigned address gives nobody access.
- Nobody is created by signing in. A super admin adds an admin by email and
  role, without a password.

### Step 2: switch passwords off

- `ADMIN_PASSWORD_LOGIN = "off"` in the Worker configuration closes
  `POST /api/admin/login` and the password routes, and hides the form.
- Switch it off only after you have signed in with Google in production.
- `ADMIN_PASSWORD_SERVICE_ACCOUNTS` names the admins that apps sign in as. They
  keep their password until the app uses an API token.
- The way back in, if Google is unavailable or the client breaks, is to set it
  to `on` and deploy. That needs access to your Cloudflare account.

### What you set up

- A Google OAuth web client, with the redirect URLs
  `https://auth.buildingis.art/api/admin/google/callback` and the same path on
  the dev Worker.
- `ADMIN_GOOGLE_CLIENT_ID` in the configuration, and
  `ADMIN_GOOGLE_CLIENT_SECRET` as a Worker secret.

## Phase 3: CLI

Status: done. Live in production since 2026-12-18. `upgrade` waits for npm, see
question 6, and `test login` was not yet tried with a real provider. Usage is in
[cli/README.md](../cli/README.md).

`authctl` should feel like the Auth0 CLI and the PostHog wizard: one command
gets a person from nothing to working sign-in, every command asks for what is
missing, and an agent can run the same commands without any question. Both tools
were read on 2026-12-17.

### What we take from each

| From | What they do | What `authctl` does |
| --- | --- | --- |
| Auth0 | `auth0 login` shows a code that you approve in the browser | `authctl login`, approved in the admin manager |
| Auth0 | A command without flags asks, with pickers | The same, for every command |
| Auth0 | `auth0 quickstarts setup` detects the project, creates the app and writes its config | `authctl setup` |
| Auth0 | `auth0 test login` and `auth0 logs tail` | `authctl test login` and `authctl logs tail` |
| Auth0 | `auth0 api` calls any route | `authctl api` |
| Auth0 | `auth0 tenants use` and `--tenant` | `authctl use` and `--env` |
| Both | They notice an agent, then print JSON and never ask | The same |
| PostHog | `npx ... wizard` needs no install and works on your code | `npx authctl setup`, which passes the code work to the agent you already have |
| PostHog | `hog api` runs the tools of their MCP server | `authctl api` runs the tools of ours |
| PostHog | `hog mcp add` and `hog skills add` | `authctl mcp add` and `authctl skill add` |
| PostHog | `posthog.json` in the project, the token in the keychain | `authctl.json` in the project, the token in the keychain |
| PostHog | Its own exit code when a person has to act | Exit code 3 |

One thing we leave out: the PostHog wizard runs its own paid AI agent that
edits your code. `authctl` does the parts that are certain and gives the rest to
Claude Code, Codex or Cursor with a ready prompt. That costs nothing to run and
sends no source code to this service.

### How it feels

The first run, inside another app:

```text
$ npx authctl setup

  Not signed in. Open https://auth.buildingis.art/admin/connect
  and check that it shows this code:  WDJB-MJHT

  ✔ Signed in as Assaf
  ✔ Found Next.js in ./package.json

  ? Which project is this app?
  ❯ Create a new project
    Journal
    Calisthenics Care

  ? Project name            my-app
  ? Where does it run?      https://my-app.com
  ? How do people sign in?  ◉ Email and password  ◉ Google  ○ Apple

  Google needs a client that only you can create.
  1. Open https://console.cloud.google.com/auth/clients
  2. Add this redirect URL:  https://my-app.com/auth/callback
  ? Client id      ...
  ? Client secret  ▪▪▪▪▪▪▪▪

  This will
    + create project my-app
    + switch on Google
    + write authctl.json, and 2 lines in .env.local
    + add the auth server to .mcp.json
  ? Continue?  Yes

  ✔ Done

  ? Let Claude Code add the sign-in pages now?
  ❯ Yes, start it here
    Copy the prompt
    No, I will write the code
```

A command without its flags asks for them:

```text
$ authctl users suspend
  ? Which user?  (type to search)  anna@example.com
  ? Suspend anna@example.com? Their sessions end now.  Yes
  ✔ Suspended
```

The same command, run by an agent or a script:

```text
$ authctl users suspend anna@example.com --yes
{"id":"usr_1","email":"anna@example.com","status":"suspended"}
```

### Commands

| Group | Commands |
| --- | --- |
| Start | `setup`, `login`, `logout`, `whoami`, `use`, `open`, `doctor` |
| `projects` | `list`, `show`, `create`, `update`, `delete`, `describe` |
| `users` | `list`, `show`, `create`, `update`, `suspend`, `restore`, `delete`, `reset-password`, `resend-verification`, `import` |
| `providers` | `list`, `set`, `enable`, `disable`, `remove` |
| `templates` | `list`, `show`, `set`, `reset` |
| `email` | `list`, `set`, `remove` |
| `logs` | `list`, `tail` |
| `test` | `login`, `email` |
| `api` | `list`, `search`, `show`, `call` |
| Agents | `mcp add`, `mcp remove`, `skill add`, `commands` |
| Rest | `settings`, `tokens list`, `admins list`, `completion`, `upgrade` |

- `describe` prints what another app needs and what is still missing. It is the
  `get_integration_guide` tool of the MCP server.
- `doctor` checks the sign-in of the CLI, the project, its redirect URLs, the
  allowed web origins and the email provider, and says how to fix each problem.
- `open` opens the page of the project in the admin manager.
- Creating tokens and managing admins stay in the browser, as decided in
  phase 1.

### New features reach it without an update

`authctl api` reads its list from the MCP server at `/mcp` every time. A tool
that is deployed there works at once in every installed copy:

```bash
authctl api search provider
authctl api call set_oauth_provider --json '{"projectId":"my_app"}'
```

The named commands, such as `users suspend`, are a friendlier layer and need a
new version of the CLI. The CLI says when one is out.

### Rules for every command

- It asks only when a person is at the terminal. With `--no-input`, in CI, or
  when an agent runs it, a missing value is an error that names the flag.
- An agent is recognised by its environment variables. `--agent` and
  `AUTHCTL_AGENT=0` overrule that.
- `--json` prints data on standard output. Messages go to standard error, so a
  pipe stays clean.
- Every change shows what it will do first. `--dry-run` stops there. Deletes
  need a yes, or `--yes`.
- Passwords and client secrets come from a hidden prompt or from standard
  input. An argument would end up in the shell history.
- Exit codes: 0 worked, 1 the service refused, 2 wrong usage, 3 a person has to
  act, such as signing in.
- An error says what to run next, for example `Run: authctl login`.

### Signing in

1. `authctl login` asks the service for a short code and opens
   `/admin/connect`. On a machine without a browser it prints the address.
2. You sign in with Google as always. The page shows the code, the name of the
   machine, and the access you are about to give: read only or read and write,
   one project or all, and for how long.
3. You approve, and the CLI receives an ordinary API token. It is listed on the
   **API tokens** page and can be revoked there.

The code lives for ten minutes and works once, and only its hash is stored. The
page tells you to approve only a code that you see in your own terminal, because
this kind of sign-in can be abused by sending somebody else a code.

`AUTHCTL_TOKEN` and `AUTHCTL_URL` replace all of this in CI.

| What is stored | Where |
| --- | --- |
| The token | The macOS keychain. Elsewhere, a file that only you can read |
| Which service and project | `authctl.json` in the app. No secret, so it is committed |
| Named targets, such as production and dev | `~/.config/authctl/config.json` |

### What the service still needs

| Gap | Change |
| --- | --- |
| A terminal cannot get a token. Only a signed-in browser can create one | One table for waiting sign-ins, routes to start, approve and collect, and the page `/admin/connect` |
| `audit-logs` takes a limit and no starting point, so `logs tail` would read the same rows again | An optional `since` on that route |
| A new web address needs a deploy, because `CLIENT_ORIGINS` is a Worker variable. `setup` could not finish | Each project has its own `webOrigins`. The variable still works for every project |
| `test email` has no route | `POST /api/admin/projects/:id/email-templates/:type/test`, which sends to the admin who asks |
| Only a super admin can change a provider | Nothing. `setup` says so before it starts |

### Order of work

| Step | Contents | Status |
| --- | --- | --- |
| 3.1 | Sign-in from a terminal: table, routes, page, `login`, `logout`, `whoami` | done, in production since 2026-12-18 |
| 3.2 | `authctl api`, output, prompts, agent mode, exit codes | done, in production since 2026-12-18 |
| 3.3 | Named commands for projects, users, providers, templates, email, logs | done, in production since 2026-12-18 |
| 3.4 | Web origins for each project, from phase 4 | done, in production since 2026-12-18 |
| 3.5 | `setup`, `describe`, `doctor`, `mcp add` | done, in production since 2026-12-18. `skill add` is in phase 5 |
| 3.6 | `test login`, `test email`, `logs tail`, `completion` | done, in production since 2026-12-18. `test login` with a real provider is tested with mocks only |
| 3.7 | `upgrade`, and a note when a new version is out | todo: follows phase 6 |

After 3.2 an agent can already do everything from the command line. After 3.5 a
new app gets sign-in with one command.

### Where it differs from the design

Each line is kept on purpose. Question 10 is about the first one.

| Design | Built |
| --- | --- |
| A short code that you compare, approved at `/admin/connect` | The browser hands a one-time code to the running command, approved at `/admin/cli`. The code works only with a secret that stays in the command, lasts five minutes and is stored as a hash in `admin_cli_codes` |
| `auth.json` in the app | `authctl.json`, because Composer and Codex have an `auth.json` with secrets in it. It never decides where a token is sent: it only picks among the services you signed in to |
| `show` and `use` | `get` and `envs use` came first. Both names work |
| `setup` starts Claude Code | It prints the prompt, see question 8 |
| Creating a token stays in the browser | `tokens create` opens the same approval page, so an admin still approves each token |
| `@clack/prompts` for questions | Numbered lists. There are no dependencies, and it runs from source on Node 24 with no build |

A new default email provider also takes over from the one before. Earlier, both
stayed marked as the default and the old one kept sending.

### How it is built

- A package of its own in `cli/`, in TypeScript on Node 24, so the Worker
  bundle stays as it is.
- Arguments are parsed with `util.parseArgs` from Node. There are no
  dependencies.
- `setup` recognises Next.js, Expo, Vite, Hono and plain Node. It asks when
  there is no `package.json`.
- `setup` can run again at any time. It finds what exists and changes only what
  is missing.
- `test login` for Google listens on a fixed local address. That address has to
  be registered at Google and in the project, so the command checks this and
  asks before it adds it to a project.

## Phase 4: settings that need a deploy

Status: doing. Web origins moved to phase 3 and are built there. Apple audiences
and senders are todo.

Move `CLIENT_ORIGINS`, `APPLE_AUDIENCES` and `PROJECT_SENDERS` to per-project
rows that the CLI can edit. The Worker reads the row together with today's
variable, so live projects keep their current values and nothing has to be
migrated on the day. `APPLE_PRIVATE_KEY` and `SERVICE_TOKENS` stay as Worker
secrets.

## Phase 5: skill

Status: doing. Merged and live since 2026-12-19. Its steps and code were followed
by hand in an empty Next.js app against a local service: registering, a
protected page, refreshing and signing out worked. Still to do: the trial where
a fresh Claude has only the skill, and a real Google sign-in.

The skill is in [skills/auth-service](../skills/auth-service/SKILL.md).
`authctl skill add` copies it to `~/.claude/skills/`, so every project has it.

- It triggers on requests such as "add sign-in to this app" or "add Google
  login", and on looking after users and emails.
- It has the steps for a new app, a provider, the users, the emails and a
  sign-in that fails. Each says what to ask you for.
- It tells the agent to start with `whoami` and `describe`, to use `--dry-run`,
  and to ask before anything is removed.
- It takes the routes from `get_integration_guide`, so it stays right when a
  route changes, and carries no internals of this service.
- It brings two files for the app, `auth-client.ts` and `auth-server.ts`. They
  run against the real service in `test/skill/`.

Two things came out while writing it:

- **Provider sign-in needs the server of the app.** The service ties it to a
  `SameSite=Lax` cookie on its own domain. A browser drops that cookie for an app
  on another domain. The guide and `llms.md` said otherwise and are corrected.
- **Passwords must not go through the server of the app.** The limit is five
  failed sign-ins a minute for each address, and behind a server everybody has
  the same one.

`test/skill/skill.test.ts` fails when the skill names a command, a flag or a
route that does not exist.

## Phase 6: npm and other ways to install

Status: doing. The package and the release workflow are built. Nothing is
published yet.

Node refuses TypeScript inside `node_modules`, so `npm run build:cli` compiles
the CLI to JavaScript in `cli/dist` and puts the skill next to it. The result has
no dependencies. A clone still runs from TypeScript as before.

| Way | Command for the user | Needs |
| --- | --- | --- |
| npm | `npm install -g authctl`, or `npx authctl setup` | The first publish by hand |
| GitHub Releases | `npm install -g` with the address of the file | A tag `authctl-v0.1.0` |
| Homebrew | `brew install assafmashiah/tap/authctl` | The release, and a repository `homebrew-tap` |

Steps for the first version:

1. Done: the MIT licence is in `cli/` and `skills/`.
2. Merge, then push the tag `authctl-v0.1.0`. The workflow
   `release-cli.yml` makes the release on GitHub. Its npm job fails this once,
   unless step 3 came first.
3. Run `npm login` and publish the file of the release by hand. npm accepts a
   trusted publisher only for a package that exists.
4. On npmjs.com, make `release-cli.yml` of this repository the trusted publisher
   of `authctl`. Later tags then publish without a token.
5. Put the `authctl.rb` of the release in the Homebrew tap.
6. Change the install steps in the README, `cli/README.md`, the skill and the
   public page. On the page that is step 1 of `#install` in `site/index.html`,
   and `test/site/page.test.ts` expects the clone lines today.

## Keeping production working

- Migrations only add tables or columns.
- Before phase 1, tests pin the current responses of every public
  `/api/auth/*` route. They have to pass unchanged after each phase.
- Each phase goes to the dev Worker (`npm run deploy:dev`) first, with a smoke
  run of the CLI, the admin UI and one sign-in. Production follows after your
  go-ahead.
- Each phase ships alone, so it can be rolled back alone.

## Testing

Each phase follows the test-first workflow in `CLAUDE.md`.

- Phase 1: one failing test per gap, then token tests for expiry, revocation,
  scope, a disabled owner and a project mismatch.
- Phase 2: tests for an unknown, disabled and unverified Google account, a
  reused state, a changed email, and passwords switched off.
- Phase 3: client and command tests against a mocked `fetch`, then one run
  against `wrangler dev` with a local database. For sign-in: an expired, reused,
  refused and guessed code, and an approval without a browser session. For
  `setup`: a run in an empty app of each kind, and a second run that changes
  nothing.
- Phase 4: tests that a variable alone, a row alone and both together work.
- Phase 5: a trial on an empty project, asking Claude to add Google sign-in with
  only the skill installed.

The CLI tests are in `test/cli/`. `npm run type-check` covers `src/` and `cli/`.

## Follow-up questions

1. Does "create more templates" mean changing the nine existing types for each
   project, as planned here, or adding your own types? New types need a
   database change and a route that sends them.
2. Should an agent get a token for one project only, or one that can also
   create projects?
3. Does any app or script read `jwtSecret` from the admin API today? It stops
   getting it when phase 1 is deployed.
4. Does anyone else hold a `viewer` or `admin` account? If so, plan a rotation
   of the project JWT secrets after phase 1. It signs everyone out.
5. Which Google account, or Google Workspace domain, should admins use? Does
   its email match your current admin account?
6. Answered on 2026-12-19: yes, `authctl` goes to npm and other places, see
   phase 6.
7. Which kinds of app do you start most often? The first five for `setup` are a
   guess.
8. Should `setup` start Claude Code by itself when you say yes, or only copy the
   prompt?
9. How long should a sign-in from the terminal last? This plan uses 90 days,
   the same as any other token.
10. Should the sign-in change to the short code you compare, or stay as built?
    The built one is harder to abuse: the code goes back to the computer of the
    admin who approved, or that admin has to copy it by hand. The short code is
    easier on a machine without a browser.
11. Answered on 2026-12-19: MIT for `cli/` and `skills/`. The rest of the
    repository has no licence, and neither has the project it started from.
12. May there be a public repository `AssafMashiah/homebrew-tap`? A formula in
    this repository would start a production deploy for each release.

Answered on 2026-12-17: the MCP server and the CLI both stay, and the CLI
follows the experience of Auth0 and PostHog.

Answered on 2026-12-18: only a signed-in browser ends other tokens. `logout`
still ends its own.

<!-- markdownlint-configure-file {"MD013": {"tables": false}} -->
