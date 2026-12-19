# Remote MCP server plan

Status: doing

Created 2026-12-17. The agent that implements a step updates its status, then
updates the status above to match.

## Goal

An agent that works on any other app connects to
`https://auth.buildingis.art/mcp` with a token and can do everything the auth
service offers an agent: set up a project, its providers, users and emails, and
try the sign-in routes the app will call.

## Do other projects see new tools

Yes. The server is remote, so the other project stores a URL and a token and
nothing else. The list of tools lives in this Worker.

| Change here | What the other project does |
| --- | --- |
| A new tool, a new field, a better description | Nothing. It is there the next time the agent connects |
| A new tool while an agent is connected | Reconnect (`/mcp` in Claude Code) or start a new session |
| A tool is renamed or removed | Nothing to install, but saved prompts and permission rules use the old name |
| The token expires (90 days by default, 365 at most) or is revoked | Create a token and replace the old value |
| The token is `read`, and the new tool writes | Create a `write` token |
| The token is limited to one project, and the new tool is outside it | Create a wider token |

The MCP does not change the code of the other app. A new sign-in route is
visible to the agent at once, and the app uses it when somebody adds the call.

## How the list stays complete

Every tool is one entry in `src/mcp/tools.ts` that names a route of the service.
`test/mcp/coverage.test.ts` reads the real routes and fails when:

- a route has neither a tool nor a written reason to have none;
- a tool or a reason names a route that is gone;
- a tool points to a route that refuses API tokens.

A new route therefore cannot be finished without deciding what agents get. It is
a decision and not an automatic export, because this is an auth service and a
new route should not reach every agent by accident.

## Design

- `POST /mcp` on the same Worker. No new Worker, database or migration.
- The official SDK, `@modelcontextprotocol/server`, serves both the 2026-07-28
  protocol and the older 2025 clients. It is stateless, so it needs no Durable
  Object.
- The credential is the admin API token that exists already (`aat_...`). The
  browser cookie is never accepted here.
- A tool call becomes a request to the route, inside the Worker. Role, scope,
  project limit, validation, rate limits and the audit log are those of the
  route. The MCP has no rules of its own to keep in step.
- The list shows what the token can reach: a `read` token sees reading tools, a
  project token sees the tools of its project.
- `get_integration_guide` tells an agent how to connect one project to an app.
  It is built from the same entries, so it stays current as well.

## What agents do not get

| Left out | Why |
| --- | --- |
| Create or revoke tokens, manage admins, reveal a JWT secret | These need a signed-in browser by design. A leaked token cannot make itself permanent |
| Admin login, setup and Google callbacks | They belong to a browser |
| Apple and Google sign-in and their callbacks | They need a person at the provider. The guide explains them |
| The `/service/` routes | They take the token of a project's backend |

## Steps

| Step | Status |
| --- | --- |
| Tool catalogue and coverage test | done |
| `/mcp` endpoint | done |
| Integration guide tool | done |
| Setup document for other projects: [MCP.md](MCP.md) | done |
| API tokens page in the admin manager | done |
| Deploy to dev | done |
| Connect a real client to dev | todo |
| Deploy to production | done |
| Tests for the 2026 protocol | done |
| Connect a real client to production | todo |

Checked on 2026-12-17 in the local Workers runtime: both protocol versions, a
project from creation to deletion, and Claude Code connecting from another
folder. A tool added afterwards was there on the next connection with the same
token.

Checked on the dev Worker the same day with a read-only token made on the API
tokens page: 16 reading tools and no writing ones, the projects, and the guide.
After revoking, the same token got a 401.

On 2026-12-18 the branch, merged with the new admin design, ran on dev and
passed the same check. Then a write token limited to `test_project` saw 41
tools, none to create or delete a project or manage admins, changed the
description of the project and changed it back, and was refused another
project. Each write was in the audit log with the name of the token. A coding
agent connecting has not been tried there yet.

Later on 2026-12-18 the read-only check ran again on dev with the dependency
updates, this time with both protocol versions. A client of the 2026 protocol
found the server through `server/discover` and saw the same 16 tools. The
automated tests then covered only the older protocol, so tests for the 2026
one were added: discovery, the same tools as the older protocol, a tool call,
a writing tool refused to a read token, and a missing or revoked token
refused. With `/mcp` made to refuse only 2026 requests, those 5 tests fail and
the rest pass.

The merge of PR 32 reached production on 2026-12-18 as version `f0f0e66a`.
Checked there without credentials: `/mcp` refuses a missing, wrong or session
token with a 401 and another web page with a 403, the token routes want an
admin session, and the admin page serves the same build as dev. A coding agent
with a production token is the remaining check.

Found on the way and fixed: `POST /api/admin/projects` accepted `siteUrl` and
`redirectUrls` and did not store them.

## Follow-up questions

1. Is a token in a header enough, or do you also want the MCP in claude.ai and
   ChatGPT? Those connect with OAuth sign-in, which is a separate step. Claude
   Code, Codex, Cursor and VS Code work with the token.
2. Should each app get a token for its own project, or one token for all? This
   plan recommends one per project.
3. Two actions exist only for a project's backend: ending every session of a
   user, and deleting an account with all its records. The admin delete only
   marks a user as deleted. Should admins, and so agents, get both?

Answered on 2026-12-17:

- The admin manager gets a page for tokens. It is built.
- The CLI comes as well. Its plan is phase 3 of
  [CLI-AND-SKILL-PLAN.md](CLI-AND-SKILL-PLAN.md).

<!-- markdownlint-configure-file {"MD013": {"tables": false}} -->
