import { createMcpHandler, McpServer, type CallToolResult } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { adminApiTokenService, API_TOKEN_PREFIX, type AdminApiTokenView } from '../services/admin-api-token-service';
import { isOpenToTenants } from '../middleware/admin-auth';
import type { AdminUser, Env } from '../types';
import { integrationGuide } from './integration-guide';
import { onlyReads, ROUTE_TOOLS, type RouteTool } from './tools';

/** Send a request through the routes of this service, without leaving the Worker. */
export type Dispatch = (request: Request) => Response | Promise<Response>;

interface Caller {
  admin: AdminUser;
  token: AdminApiTokenView;
  /** The value of the token, to pass on to the routes of the admin API. */
  credential: string;
}

/**
 * The MCP server: the routes of this service as tools, for agents that work on other apps.
 *
 * A call becomes a request to the route of the tool. The route decides who may do what, checks the
 * arguments again and writes the audit log, exactly as for any other caller. Nothing is kept between
 * requests, so a deploy is all it takes for every connected project to get new tools.
 */
export async function serveMcp(request: Request, env: Env, dispatch: Dispatch): Promise<Response> {
  if (!comesFromAllowedPage(request, env)) return refusal(403, 'This origin may not call the MCP server');

  const credential = /^Bearer\s+(\S+)$/i.exec(request.headers.get('Authorization') ?? '')?.[1];
  if (!credential?.startsWith(API_TOKEN_PREFIX)) return refusal(401, 'An API token is required');

  let caller: Caller;
  try {
    caller = { ...(await adminApiTokenService.verify(env, credential)), credential };
  } catch (error) {
    if ((error as { statusCode?: number }).statusCode !== 401) throw error;
    return refusal(401, 'The API token is not valid');
  }

  return createMcpHandler(() => buildServer(request, env, caller, dispatch)).fetch(request);
}

function buildServer(request: Request, env: Env, caller: Caller, dispatch: Dispatch): McpServer {
  const { admin, token } = caller;
  const server = new McpServer(
    { name: 'auth-service', title: 'Auth service', version: '1.0.0' },
    {
      // A deploy ends the server that would announce a change, so clients read the list when they connect.
      capabilities: { tools: { listChanged: false } },
      instructions: [
        'Sign-in, users, sign-in providers and emails for apps. Each app is one project.',
        'To connect an app, start with get_integration_guide. The member_ tools try the routes that the app calls.',
        'Ask the person you work for before you delete anything, and for every secret you need.',
        `This token belongs to an admin with the role ${admin.role} and may ${token.scope === 'read' ? 'only read' : 'read and write'}.`,
        token.projectId ? `It is limited to the project ${token.projectId}.` : '',
      ].filter(Boolean).join('\n'),
    },
  );

  for (const tool of ROUTE_TOOLS.filter(each => isWithinReach(each, caller))) {
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: tool.input,
        annotations: {
          readOnlyHint: onlyReads(tool),
          destructiveHint: tool.destructive ?? tool.method === 'DELETE',
          openWorldHint: false,
        },
      },
      async (args: Record<string, unknown>) => callRoute(tool, args, request, caller, dispatch),
    );
  }

  server.registerTool(
    'get_integration_guide',
    {
      title: 'How to connect an app',
      description:
        'Everything the code of an app needs to use one project: the base URL, the providers, the routes to call ' +
        'with their fields, the pages that emails link to, and what is still missing. Call it before you write code.',
      inputSchema: z.strictObject({ projectId: z.string().min(1).describe('The id of the project') }),
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    async ({ projectId }) => {
      const read = async (name: string) => {
        const tool = ROUTE_TOOLS.find(each => each.name === name)!;
        return dispatchTool(tool, { projectId }, request, caller, dispatch);
      };
      const project = await read('get_project');
      if (!project.ok) return toResult(project);
      const providers = await read('list_oauth_providers');

      return text(JSON.stringify(integrationGuide({
        origin: new URL(request.url).origin,
        // The apps of the service itself are no business of a customer.
        clientOrigins: admin.tenantId ? '' : env.CLIENT_ORIGINS ?? '',
        project: ((await project.json()) as { data: any }).data,
        // A viewer may read the project and not its providers.
        providers: providers.ok ? ((await providers.json()) as { data: any[] }).data : null,
      })));
    },
  );

  return server;
}

/** The routes outside one project that a token of one project may read. */
const OPEN_TO_PROJECT_TOKENS = new Set(['whoami', 'list_projects', 'list_audit_logs']);

/**
 * Whether the token could use the tool at all, so that an agent is not shown what it would be refused.
 *
 * This only shapes the list. The admin API refuses on its own, and a test holds the two together.
 */
function isWithinReach(tool: RouteTool, { admin, token }: Caller): boolean {
  if (admin.tenantId && !isMemberRoute(tool) && !isOpenToTenants(`${tool.method} ${tool.path}`)) return false;
  if (token.scope === 'read' && !onlyReads(tool)) return false;
  if (!token.projectId || OPEN_TO_PROJECT_TOKENS.has(tool.name)) return true;
  return tool.path.includes('/:projectId') && tool.name !== 'delete_project';
}

async function callRoute(
  tool: RouteTool,
  args: Record<string, unknown>,
  request: Request,
  caller: Caller,
  dispatch: Dispatch,
): Promise<CallToolResult> {
  // The routes of members are open to everybody, so the limit of the token is held here.
  if (isMemberRoute(tool) && caller.token.projectId && args.projectId !== caller.token.projectId) {
    return text('This token is limited to one project', true);
  }
  return toResult(await dispatchTool(tool, args, request, caller, dispatch));
}

const isMemberRoute = (tool: RouteTool) => tool.path.startsWith('/api/auth/');

/** Turn the arguments of a tool into a request to its route. */
async function dispatchTool(
  tool: RouteTool,
  args: Record<string, unknown>,
  original: Request,
  caller: Caller,
  dispatch: Dispatch,
): Promise<Response> {
  const { accessToken, ...rest } = args;

  const inPath = new Set<string>();
  let path: string;
  try {
    path = tool.path.replace(/:(\w+)/g, (_, name: string) => {
      inPath.add(name);
      return pathSegment(String(rest[name]));
    });
  } catch {
    return Response.json({ success: false, error: 'An id in the arguments is not valid' }, { status: 400 });
  }
  const fields = Object.entries(rest).filter(([name, value]) => !inPath.has(name) && value !== undefined);

  const url = new URL(path, original.url);
  // The admin routes get the token of the agent. The member routes get the token of the member, or nothing.
  const bearer = isMemberRoute(tool) ? accessToken : caller.credential;
  const headers = new Headers();
  if (bearer) headers.set('Authorization', `Bearer ${bearer}`);
  // Rate limits and the audit log are about the caller, and not about this server.
  for (const name of ['cf-connecting-ip', 'x-forwarded-for', 'x-real-ip', 'user-agent']) {
    const value = original.headers.get(name);
    if (value) headers.set(name, value);
  }

  if (tool.method === 'GET') {
    for (const [name, value] of fields) url.searchParams.set(name, String(value));
    return dispatch(new Request(url, { headers }));
  }
  headers.set('Content-Type', 'application/json');
  const body = tool.bodyFrom ? rest[tool.bodyFrom] : Object.fromEntries(fields);
  return dispatch(new Request(url, { method: tool.method, headers, body: JSON.stringify(body) }));
}

/** One part of a path. A URL climbs up on "." and "..", encoded or not, so they are never an id. */
function pathSegment(value: string): string {
  if (value === '' || value === '.' || value === '..') throw new Error('Not an id');
  return encodeURIComponent(value);
}

async function toResult(response: Response): Promise<CallToolResult> {
  const body = await response.text();
  return text(body, !response.ok || refusedInBody(body));
}

/** A few routes answer 200 and say in the body that it did not work. */
function refusedInBody(body: string): boolean {
  try {
    return (JSON.parse(body) as { success?: unknown }).success === false;
  } catch {
    return false;
  }
}

function text(value: string, isError = false): CallToolResult {
  return { content: [{ type: 'text', text: value }], ...(isError && { isError }) };
}

/** Agents send no Origin. A browser does, and only the pages of this service may call from one. */
function comesFromAllowedPage(request: Request, env: Env): boolean {
  const origin = request.headers.get('Origin');
  if (!origin) return true;
  const allowed = (env.ADMIN_DOMAIN ?? '').split(',').map(entry => entry.trim());
  return origin === new URL(request.url).origin || allowed.includes(origin);
}

function refusal(status: 401 | 403, error: string): Response {
  return Response.json(
    { success: false, error },
    { status, headers: status === 401 ? { 'WWW-Authenticate': 'Bearer realm="auth-service"' } : {} },
  );
}
