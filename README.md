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

## What it does

- **Projects.** Each project has its own user table, its own JWT secret and its own settings.
- **Sign-in.** Email and password, or Google, GitHub, Microsoft and Apple.
- **Emails.** Welcome, confirmation, password reset, magic link, email change and one-time code. A project can have its
  own version of each.
- **Email delivery.** SendGrid, Postmark, Mailgun, Brevo, MailerSend, Mailchimp, Mailjet, SMTP2Go, Mailtrap, Resend,
  Cloudflare or your own SMTP server, with a fallback for when the first one fails.
- **Audit log.** Sign-ins, password resets and admin changes, per project and for the whole service.
- **Rate limits.** Too many failed sign-ins from one address, or for one person, are blocked for a while.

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

Admins sign in with Google, with a password, or with either one. Setup is in
[docs/ADMIN-GOOGLE-LOGIN.md](docs/ADMIN-GOOGLE-LOGIN.md).

## Use it from your app

Give your coding agent [docs/llms.md](docs/llms.md). It lists every endpoint with request and response examples. The same
reference is in the admin under **API docs**, with a Postman collection to download.

Scripts and agents call the admin API with an API token in place of a browser session. A token has a scope, read or write.
Create one in the admin under **API tokens**. See the top of [docs/llms.md](docs/llms.md).

The service is an MCP server too, at `/mcp`. An agent that works on your app can set up the project and look up the routes
by itself. See [docs/MCP.md](docs/MCP.md).

## Run it from the command line

`authctl` does what the admin does: projects, users, providers, email templates and the rest.

```bash
npm install -g ./cli
cd ../my-app
authctl setup
```

`setup` signs you in, creates the project, writes the config of the app and prints a prompt for your coding agent.

Every command works with flags alone, so scripts and agents can use it too. See [cli/README.md](cli/README.md).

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

Make a separate value for each one with `openssl rand -base64 32`.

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

Tests come before code here. The guidelines for people and agents are in [CLAUDE.md](CLAUDE.md).

## Built with

[Hono](https://hono.dev/), [Drizzle](https://orm.drizzle.team/), [React](https://react.dev/) and
[Tailwind CSS](https://tailwindcss.com/) on [Cloudflare Workers](https://workers.cloudflare.com/).

Auth started from [evilUrge/cloudflare-auth](https://github.com/evilUrge/cloudflare-auth).
