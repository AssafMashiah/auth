<!-- markdownlint-configure-file {
  "MD013": {"line_length": 120, "code_blocks": false, "tables": false}, "MD033": false, "MD041": false
} -->

<div align="center">
  <img src="admin/public/icon.svg" alt="The Auth icon, a clay dot on paper" width="96" />

# Auth

One place for the sign-in of all your projects. It runs on Cloudflare Workers with a D1 database.

</div>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/project-dark.png" />
  <img src="docs/images/project-light.png" alt="The admin, with the projects in the side menu" />
</picture>

[Install](#install) · [Features](#features) · [How to use it](#how-to-use-it) · [The admin](#the-admin) ·
[This deployment](#this-deployment) · [Deploy your own](#deploy-your-own) · [Develop](#develop)

## Install

You need [Node.js](https://nodejs.org/) 24 or later, and the address of a running service.
[Deploy your own](#deploy-your-own) if you have none.

**1. Install the command line**, [`authctl`](https://www.npmjs.com/package/authctl), from npm:

```bash
npm install -g authctl
```

Run the same command again to update it.

**2. Sign in** to your service. The browser opens and you approve it there:

```bash
authctl login --url https://auth.example.com
```

**3. Add the skill**, so that Claude Code can use the service in all of your projects:

```bash
authctl skill add
```

Then open Claude Code in an app and ask it to "add login to this app". Use `authctl skill add --here` to keep the skill
in one app, or `--dir PATH` for the skills folder of another agent. Run the command again after an update.

The skill is also a Claude Code plugin, which installs `authctl` when you first use it. Use this or `authctl skill add`, not
both:

```bash
claude plugin marketplace add AssafMashiah/auth
claude plugin install authctl@assafmashiah-auth
```

## Features

### For the people who use your apps

- **Email and password**, with a confirmation email and a password reset.
- **Google, GitHub, Microsoft and Apple.** You choose the providers for each project.
- **An account they control.** They can connect or disconnect Google and Apple, change their email address, set a
  password, sign out other devices and delete the account.

### For each project

- **Separate users.** Each project has its own user table, JWT secret and session lengths.
- **Its own emails.** Change the subject and the text of every email, and send yourself a test.
- **Its own web addresses.** A new web app may call the service without a deploy.
- **An import from Supabase.** Users come over with their names and providers, and set a new password.

### For you

- **An admin in the browser** for projects, users, providers, emails and settings.
- **A command line**, `authctl`, that does the same, connects an app in one command and finds what is wrong.
- **A skill for coding agents.** Ask for a login in any app, and the agent knows the steps.
- **An MCP server**, so a coding agent can set up a project and look up the routes by itself.
- **Admin roles and API tokens.** A token reads or writes, covers one project or all of them, and ends on a date.
- **An audit log** of sign-ins, password resets and admin changes.

### Under the hood

- **Email delivery** through SendGrid, Postmark, Mailgun, Brevo, MailerSend, Mailchimp, Mailjet, SMTP2Go, Mailtrap,
  Resend, Cloudflare or your own SMTP server, with a fallback for when the first one fails.
- **Rate limits.** Too many failed sign-ins from one address, or for one person, are blocked for a while.
- **Short sessions.** An access token lasts an hour by default. A refresh token changes each time it is used.
- **Protected secrets.** Passwords are hashed with bcrypt, and provider secrets are encrypted.

## How to use it

[Install](#install) the command line first. With the skill, your coding agent does these steps for you.

### 1. Connect your app

In the folder of your app:

```bash
authctl setup
```

It asks for the address of the service and signs you in. Then it creates the project, writes the config of the app and
prints a prompt that has your coding agent write the sign-in pages. It shows every change before it makes it.

### 2. Sign people in

Every route of a project starts with `/api/auth/<project id>`. The sign-in form calls it from the browser:

```ts
const base = `${AUTH_URL}/api/auth/${AUTH_PROJECT_ID}`;

const response = await fetch(`${base}/login`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ email, password }),
});
const { success, data, error } = await response.json();
// data: { user, accessToken, refreshToken }
```

Send passwords from the browser and not through your own server. The service blocks an address after a few failed
sign-ins, and behind your server all of your users share one address.

Your server asks the service who an access token belongs to:

```ts
const me = await fetch(`${base}/me`, { headers: { Authorization: `Bearer ${accessToken}` } });
```

| Route | What it does |
| --- | --- |
| `POST /register` | Creates an account and sends the confirmation email |
| `POST /login` | Signs in with an email address and a password |
| `POST /refresh` | Gives a new pair of tokens for a refresh token |
| `POST /logout` | Ends the session |
| `GET /me` | Tells who an access token belongs to |
| `POST /forgot-password`, `POST /reset-password` | Send the reset email, and set the new password |

`authctl projects describe my_app` prints the addresses for your project. The full list, with examples, is in
[docs/llms.md](docs/llms.md) and in the admin under **API docs**, where you can also download a Postman collection.

### 3. Check it

```bash
authctl doctor my_app
authctl test email welcome --project my_app
authctl logs tail --project my_app
```

`doctor` names each problem with the command that fixes it.

### Everyday commands

```bash
authctl users list --project my_app --search dana
authctl users reset-password dana@example.com --project my_app
authctl providers set google --project my_app --client-id ID --client-secret-stdin < secret.txt
authctl templates set welcome --project my_app --subject "Welcome" --html welcome.html
```

Every command works with flags alone, so scripts can use it too. More is in [cli/README.md](cli/README.md).

### Use it with a coding agent

The [skill](skills/auth-service/SKILL.md) covers new apps, providers, users, emails and sign-ins that fail.
`authctl skill add` installs it.

`authctl setup` also connects Claude Code to the MCP server of the service, at `/mcp`. `authctl mcp add --client
cursor` does the same for Cursor. The agent needs an API token, see [docs/MCP.md](docs/MCP.md). An agent without MCP
can read [docs/llms.md](docs/llms.md).

### Call the admin API

Scripts send an API token in place of a browser session. Create one in the admin under **API tokens**, or with
`authctl tokens create`. The top of [docs/llms.md](docs/llms.md) shows how to send it.

## The admin

Open `/admin` on your deployment. It starts on your first project, and the side menu lists the others.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/users-dark.png" />
  <img src="docs/images/users-light.png" alt="The users of a project, with their status and last sign-in" />
</picture>

It works on a phone too.

<img src="docs/images/phone.png" alt="The side menu on a phone, with the list of projects open" width="280" />

The pictures show made-up projects and people.

### Who can do what

| Role | Can |
| --- | --- |
| Super admin | Everything: projects, sign-in providers, emails, settings and the other admins |
| Admin | Edit projects and their users, and read the settings and the audit log |
| Viewer | Read the projects and their users |

A customer gets a **tenant**: a group of projects with admins of its own, who see nothing else. See
[docs/TENANTS.md](docs/TENANTS.md).

Admins sign in with Google, with a password, or with either one. Setup is in
[docs/ADMIN-GOOGLE-LOGIN.md](docs/ADMIN-GOOGLE-LOGIN.md).

## This deployment

This repository runs on Cloudflare Workers, in the Cloudflare account `5eab29f46ec31fb183a82b0861479d5c`. Cloudflare
Workers Builds deploys it from GitHub when a branch changes. GitHub Actions only checks the code
([.github/workflows/checks.yml](.github/workflows/checks.yml)) and deploys nothing.

| | Production | Dev |
| --- | --- | --- |
| Branch | `main` | `dev` |
| Config | `wrangler.toml` | `wrangler.dev.toml` |
| Worker | `auth` | `auth-dev` |
| Address | `auth.buildingis.art` | `auth-dev.buildingis.art` |
| D1 database | `auth-db` | `auth-db-dev` |
| Admin password login | off, except for service accounts | on |

Production also serves the [public page](https://buildingis.art/auth/) on `buildingis.art/auth/*` and
`www.buildingis.art/auth/*`, in front of the site at `buildingis.art`. Both Workers serve the admin from `admin/dist`
and send email through the Cloudflare Email Service binding `EMAIL`.

Never delete `main` or `dev`. To deploy by hand from your own machine:

```bash
npm run deploy       # production: builds the admin, applies the migrations to auth-db, deploys auth
npm run deploy:dev   # dev: the same with wrangler.dev.toml
```

## Deploy your own

You need [Node.js](https://nodejs.org/) 24 or later, a Cloudflare account and
[Wrangler](https://developers.cloudflare.com/workers/wrangler/install-and-update/).

### 1. Install

```bash
npm install
cd admin && npm install && cd ..
```

### 2. Create the database

```bash
wrangler d1 create auth-db
```

`wrangler.toml` holds the settings of the deployment this repository belongs to. Put your own `database_id` and your own
domain there.

### 3. Deploy

This builds the admin, applies the migrations and deploys the Worker.

```bash
npm run deploy
```

### 4. Set the secrets

```bash
wrangler secret put ADMIN_SESSION_SECRET
wrangler secret put ENCRYPTION_KEY
wrangler secret put AUTH_BOOTSTRAP_SECRET
```

Make a separate value for each one with `openssl rand -base64 32`. These are optional:

| Secret | For |
| --- | --- |
| `ADMIN_GOOGLE_CLIENT_SECRET` | Google sign-in to the admin, see [docs/ADMIN-GOOGLE-LOGIN.md](docs/ADMIN-GOOGLE-LOGIN.md) |
| `ADMIN_PASSWORD_SERVICE_ACCOUNTS` | The admins that keep a password once `ADMIN_PASSWORD_LOGIN` is `off` |
| `APPLE_PRIVATE_KEY` | The Apple `.p8` key, which ends a grant at Apple when someone disconnects Apple |
| `CF_ACCOUNT_ID`, `CF_API_TOKEN` | The Cloudflare email provider, when it is not set in the admin |

For the dev Worker, add `--config wrangler.dev.toml` to each command.

### 5. Create the first admin

Follow [docs/SECURITY-BOOTSTRAP.md](docs/SECURITY-BOOTSTRAP.md) for a setup address that works once.

### 6. Limit who can call it

Browsers may call the API from its own domain only. Two settings open it to other origins, each a comma-separated list of
full origins such as `https://app.example.com`:

- `CLIENT_ORIGINS` for web apps that may call `/api/auth` of every project. To open one project only, add the address
  under **Web addresses** of the project. That needs no deploy.
- `ADMIN_DOMAIN` for pages on another domain that call `/api/admin`.

A Cloudflare custom rule can also block requests for anything but the admin and the API:

```text
(http.request.full_uri wildcard r"https://auth.example.com/*" and not starts_with(http.request.uri.path, "/admin") and not starts_with(http.request.uri.path, "/api"))
```

## Develop

```bash
cp .dev.vars.example .dev.vars
npm run db:migrate:local
npm run dev
```

Fill in `.dev.vars` before you start. The service then runs at `http://localhost:8787`.

| Command | What it does |
| --- | --- |
| `npm test` | Runs the tests |
| `npm run type-check` | Checks the types |
| `npm run build` | Builds the admin |
| `npm run build:site` | Builds the [public page](https://buildingis.art/auth/) from `site/`. The admin build does this too |

Tests come before code here. The guidelines for people and agents are in [CLAUDE.md](CLAUDE.md).

## Built with

[Hono](https://hono.dev/), [Drizzle](https://orm.drizzle.team/), [React](https://react.dev/) and
[Tailwind CSS](https://tailwindcss.com/) on [Cloudflare Workers](https://workers.cloudflare.com/).

Auth is based on the [thriv.es](https://thriv.es) auth project. Kudos to the thriv.es team for building the
foundation it grew from.

## License

`authctl` and the skill, in [cli](cli) and [skills](skills), are under the [MIT license](cli/LICENSE).
