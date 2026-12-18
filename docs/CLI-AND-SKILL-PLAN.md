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

Status: doing. Built and tested against a local copy of the service on
2026-12-17. On the dev Worker since 2026-12-18, where a Google sign-in through
`authctl login` is still to be tried. Production does not have it yet. Usage
is in [cli/README.md](../cli/README.md).

Decided while building:

- The browser hands the CLI a one-time code, and the code works only with a
  secret that stays inside the running command. The code lasts five minutes,
  works once, and is stored as a hash in the new table `admin_cli_codes`.
- `--no-browser` covers a machine without a browser: open the address on any
  device and paste the code.
- `tokens create` uses the same approval, so a token for an agent always has an
  admin behind it.
- A token that may write, and is not limited to a project, can now end other
  tokens. Before, only a browser session could. The admin has no page for
  tokens, so a lost one had no easy way to be stopped.
- A new default email provider now takes over from the one before. Before, both
  stayed marked as the default and the old one kept sending.
- `admins` only lists. Adding, changing and removing an admin, and showing a JWT
  secret, still need a signed-in browser, as phase 1 decided.
- The commands run from source on Node 24, with no build and no dependencies.

One package in `cli/`, with a binary called `authctl`. It is TypeScript on Node
24 with its own `package.json`, so the Worker bundle stays unchanged. Arguments
are parsed with Node's built-in `util.parseArgs`.

| Command group | Covers |
| --- | --- |
| `login`, `logout`, `whoami`, `tokens` | Sign in through the browser with Google, then create, list and revoke tokens |
| `projects` | `list`, `get`, `create`, `update`, `delete` |
| `users` | `list`, `get`, `create`, `update`, `suspend`, `restore`, `delete`, `reset-password`, `resend-verification`, `import` |
| `providers` | `list`, `set`, `enable`, `disable`, `remove` for Google, GitHub, Microsoft, Apple and custom |
| `templates` | `list`, `get`, `set`, `reset`, for one project or the system default |
| `email` | `list`, `set`, `remove` for email providers |
| `admins`, `settings`, `audit` | The remaining admin routes |
| `projects describe` | What another app needs: base URL, project id, enabled providers, redirect URLs, and what is still missing |

An example of adding Google to a project:

```bash
authctl providers set google --project my_app \
  --client-id "$GOOGLE_CLIENT_ID" --client-secret-stdin < google-secret.txt
```

- Every command works with flags alone, so a person or an agent can run it
  remotely. `AUTHCTL_TOKEN` and `AUTHCTL_URL` replace `login` on a machine with
  no one at the keyboard.
- `login` opens the browser. You sign in with Google and approve, and the CLI
  receives a token through a one-time code. It never sees a password.
- `--json` prints raw data. The default is a readable table.
- `templates set` reads the HTML from a file with `--html body.html`.
- User passwords and client secrets come from a prompt or stdin, never from an
  argument, so they stay out of shell history.
- `--dry-run` prints the change without sending it. Deletes ask first unless
  `--yes` is given.
- `--env` picks a named target, each with its own token.
- Exit codes are 0 for success, 1 for an API error and 2 for wrong usage.

## Phase 4: settings that need a deploy

Status: todo

Move `CLIENT_ORIGINS`, `APPLE_AUDIENCES` and `PROJECT_SENDERS` to per-project
rows that the CLI can edit. The Worker reads the row together with today's
variable, so live projects keep their current values and nothing has to be
migrated on the day. `APPLE_PRIVATE_KEY` and `SERVICE_TOKENS` stay as Worker
secrets.

## Phase 5: skill

Status: todo

`skills/auth-service/SKILL.md` in this repo, installed by copying it to
`~/.claude/skills/` or to another project.

- It triggers on requests such as "add sign-in to this app" or "add Google
  login".
- It has one recipe each for a new project, a provider, a template, a user and
  a password reset. Each lists the commands and what to ask you for, such as
  the Google client id and the redirect URL to register there.
- It tells the agent to start with `projects describe`, to use `--dry-run`
  before a write, and to ask before any delete.
- It points app code at the public routes in `docs/llms.md` and carries no
  internals of this service.

An MCP server can be added later on top of the same API client. The skill covers
agents that can run a command, so MCP matters only for ones that cannot.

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
- Phase 3: command tests that run the real routes over a local database, then
  one run against `wrangler dev` with a real browser.
- Phase 4: tests that a variable alone, a row alone and both together work.
- Phase 5: a trial on an empty project, asking Claude to add Google sign-in with
  only the skill installed.

The CLI tests are in `test/cli/`. `npm run type-check` covers `src/` and `cli/`.

## Follow-up questions

1. Does the skill replace the MCP server, or do you want both? This plan
   builds the skill and leaves MCP for later.
2. Does "create more templates" mean changing the nine existing types for each
   project, as planned here, or adding your own types? New types need a
   database change and a route that sends them.
3. Should an agent get a token for one project only, or one that can also
   create projects?
4. Does any app or script read `jwtSecret` from the admin API today? It stops
   getting it when phase 1 is deployed.
5. Does anyone else hold a `viewer` or `admin` account? If so, plan a rotation
   of the project JWT secrets after phase 1. It signs everyone out.
6. Which Google account, or Google Workspace domain, should admins use? Does
   its email match your current admin account?
7. Is `authctl` the right name, and should the CLI stay private to this repo or
   be published to npm?

<!-- markdownlint-configure-file {"MD013": {"tables": false}} -->
