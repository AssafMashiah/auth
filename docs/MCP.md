# MCP server for agents

The service is an MCP server at `https://auth.buildingis.art/mcp`. An agent that
works on another app connects to it and gets every action of the admin API that
a token may do, the sign-in routes of a project, and a guide for connecting the
app.

## Connect a project

### 1. Create a token

Give each app a token for its own project. Choose all projects only for an agent
that creates projects.

In the admin, open **API tokens** and choose **New token**:

| Field | Effect |
| --- | --- |
| Access: Read only | The agent sees only the tools that read |
| Access: Read and write | The agent sees every tool its project limit allows |
| Project: one project | The agent works on that project only, and cannot delete it |
| Project: All projects | Every project, with the role of the admin who made the token |
| Expires after | 90 days unless you choose otherwise, 1 year at most |

The token is shown once. Put it in the environment of your machine as
`AUTH_MCP_TOKEN`, and never in a file that is committed. The same dialog has the
configuration of step 2, ready to copy.

### 2. Add the server

`authctl setup` and `authctl mcp add` write this file for you. To do it by
hand for Claude Code, commit this as `.mcp.json` in the other project. It holds
no secret:

```json
{
  "mcpServers": {
    "auth": {
      "type": "http",
      "url": "https://auth.buildingis.art/mcp",
      "headers": { "Authorization": "Bearer ${AUTH_MCP_TOKEN}" }
    }
  }
}
```

Any other client that speaks Streamable HTTP and can send a header takes the
same URL and header. Clients that only connect with OAuth, such as claude.ai, are
not supported yet.

### 3. Ask for what you need

Start with something like "use the auth MCP to add sign-in to this app". The
agent calls `get_integration_guide`, which lists the routes, the fields, the
pages that emails link to, and what the project still lacks.

### The skill

The MCP server tells an agent what it can do. The skill tells it how to do the
work in the right order, and brings tested code for the session. It works with
`authctl`, with or without the MCP server:

```bash
authctl skill add
```

The skill is in [skills/auth-service](../skills/auth-service/SKILL.md).

## When this service gets a new tool

Deploy it. Every connected project has the tool the next time its agent
connects, with the same URL and the same token. An agent that is connected at
that moment has to reconnect: `/mcp` in Claude Code, or a new session.

A project has to act only in these cases:

- The token expired or was revoked. Replace the value.
- The token is `read` and the new tool writes, or the tool is outside the
  project of the token. Create a token that covers it.
- A tool was renamed or removed. Update prompts and permission rules that name
  it. Prefer adding a tool to renaming one.

The code of the other app does not change by itself. The agent can see a new
route and has to add the call.

## Add a tool

1. Add the route in `src/index.ts`, with its tests.
2. Run the tests. `test/mcp/coverage.test.ts` fails and names the route.
3. Add an entry to `ROUTE_TOOLS` in `src/mcp/tools.ts`, or to
   `ROUTES_WITHOUT_TOOL` with the reason when agents should not have it.

A field that is added to a schema in `src/utils/validation.ts` reaches the tools
that use the schema without any other change.

## What is held back

- Creating and revoking tokens, managing admins and revealing a JWT secret need
  a signed-in browser.
- Every write through the admin API is in the audit log with the name of the
  token, the route and the address of the caller. That row is not tied to the
  project, so it outlives the project: the log of a project shows what changed,
  and the full audit log shows which token changed it. The tools that start
  with `member_` call the public routes, which keep their own log.
- Values an agent sends or receives pass through its model. That includes the
  client secret of a provider and the password of a test member. Use test
  members for trying things out.

<!-- markdownlint-configure-file {"MD013": {"tables": false}} -->
