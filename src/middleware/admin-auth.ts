import { Context, Next } from 'hono';
import type { AdminUser, Env, Variables } from '../types';
import { adminAuthService } from '../services/admin-auth-service';
import { adminApiTokenService, API_TOKEN_PREFIX } from '../services/admin-api-token-service';
import { auditService } from '../services/audit-service';
import { tenantService } from '../services/tenant-service';
import { getIpAddress, getUserAgent } from '../utils/helpers';
import { AuthenticationError, AuthorizationError } from '../utils/errors';

/**
 * Admin Authentication Middleware
 * Verifies admin session and attaches admin user to context
 */
export async function adminAuthMiddleware<Path extends string>(c: Context<{ Bindings: Env; Variables: Variables }, Path>, next: Next) {
  // An API token stands on its own: a wrong one is refused, whatever cookies came with it.
  const apiToken = bearerApiToken(c.req.header('Authorization'));
  if (apiToken) return apiTokenAuth(c, next, apiToken);

  // Keep the bearer material out of JavaScript-accessible storage.
  const sessionToken = getCookie(c.req.raw, 'admin_session');

  if (!sessionToken) {
    throw new AuthenticationError('No admin session');
  }

  if (!['GET', 'HEAD', 'OPTIONS'].includes(c.req.method)) {
    const csrfCookie = getCookie(c.req.raw, 'admin_csrf');
    const csrfHeader = c.req.header('X-CSRF-Token');
    if (!csrfCookie || !csrfHeader || csrfCookie !== csrfHeader) {
      throw new AuthorizationError('Invalid CSRF token');
    }
  }

  // Verify session
  const admin = await adminAuthService.verifyAdminSession(c.env, sessionToken);

  await holdToTenant(c, admin);

  // Attach admin to context
  c.set('admin', admin);

  await next();
}

/** Routes outside one project that an admin of a tenant may call. Each answers with what is theirs only. */
const OPEN_TO_TENANTS = new Set([
  'GET /api/admin/whoami',
  'POST /api/admin/logout',
  'GET /api/admin/projects',
  'POST /api/admin/projects',
  'GET /api/admin/audit-logs',
  'GET /api/admin/tokens',
  'POST /api/admin/tokens',
  'DELETE /api/admin/tokens/current',
  'DELETE /api/admin/tokens/:id',
  'POST /api/admin/cli/approve',
]);

/**
 * Whether an admin of a tenant may call a route, on a project of their own.
 * @param route - The pattern of the route, such as `GET /api/admin/projects/:id`
 */
export function isOpenToTenants(route: string): boolean {
  return OPEN_TO_TENANTS.has(route) || /^[A-Z]+ \/api\/admin\/projects\/:/.test(route);
}

/**
 * Hold an admin of a tenant to the projects of that tenant.
 *
 * Every admin route comes through here before it looks at a role. What is not plainly theirs is refused,
 * so a route added later is closed to them until it is listed above. Another project answers as if it
 * were not there.
 */
async function holdToTenant<Path extends string>(
  c: Context<{ Bindings: Env; Variables: Variables }, Path>,
  admin: AdminUser,
): Promise<void> {
  if (!admin.tenantId) return;

  const tenant = await tenantService.get(c.env, admin.tenantId);
  if (!tenant?.enabled) throw new AuthenticationError('Admin account is disabled');
  c.set('tenant', tenant);

  const { method, path } = c.req;
  if (path.startsWith('/api/admin/projects/')) {
    const projectId: string | undefined = c.req.param('projectId') ?? c.req.param('id');
    if (!projectId) throw new AuthorizationError('Insufficient permissions');
    await tenantService.reachableProject(c.env, admin, projectId);
    return;
  }
  const pattern = `${method} ${path.replace(/^(\/api\/admin\/tokens\/)(?!current$)[^/]+$/, '$1:id')}`;
  if (!OPEN_TO_TENANTS.has(pattern)) throw new AuthorizationError('Insufficient permissions');
}

/** What any token may do, whatever its scope and project: ask who it is, and end itself. */
const ABOUT_ITSELF = new Set(['GET /api/admin/whoami', 'DELETE /api/admin/tokens/current']);

/** Routes outside one project that answer a project token with the rows of its own project only. */
const FILTERED_BY_PROJECT = new Set(['GET /api/admin/projects', 'GET /api/admin/audit-logs']);

/**
 * Let a call in with an API token.
 *
 * The token carries no cookie, so there is nothing for another site to borrow and no CSRF token to ask
 * for. What the call may do is the role of the owner, narrowed by the scope and the project of the token.
 */
async function apiTokenAuth(
  c: Context<{ Bindings: Env; Variables: Variables }>,
  next: Next,
  value: string,
) {
  const { token, admin } = await adminApiTokenService.verify(c.env, value);
  await holdToTenant(c, admin);
  const { method, path } = c.req;
  const route = `${method} ${path}`;
  const reading = method === 'GET' || method === 'HEAD';

  const record = async (status: number) => {
    if (reading) return;
    try {
      // The project is in the path. The row is not tied to it, so that it outlives the project.
      await auditService.logEvent(c.env, {
        eventType: 'admin_action',
        eventStatus: status < 400 ? 'success' : 'failure',
        adminUserId: admin.id,
        ipAddress: getIpAddress(c.req.raw),
        userAgent: getUserAgent(c.req.raw),
        eventData: { action: 'api_token_call', tokenId: token.id, tokenName: token.name, method, path, status },
      });
    } catch (error) {
      // The action already happened. Answering with a failure would invite a second try.
      console.error('The call of an API token could not be written down:', error);
    }
  };

  if (!ABOUT_ITSELF.has(route)) {
    const refusal =
      token.scope === 'read' && !reading
        ? 'This token can only read'
        : token.projectId && !withinProject(c, token.projectId, route)
          ? 'This token is limited to one project'
          : null;
    if (refusal) {
      await record(403);
      throw new AuthorizationError(refusal);
    }
  }

  c.set('admin', admin);
  c.set('apiToken', token);
  await next();
  await record(c.res.status);
}

/**
 * Whether the route belongs to the project of the token.
 *
 * Everything that is not plainly inside the project is refused, so a route added later is closed to
 * these tokens until it is placed under its project. Deleting the project itself is also refused.
 */
function withinProject(
  c: Context<{ Bindings: Env; Variables: Variables }>,
  projectId: string,
  route: string,
): boolean {
  if (FILTERED_BY_PROJECT.has(route)) return true;
  if (!c.req.path.startsWith('/api/admin/projects/')) return false;
  if (c.req.param('projectId') !== undefined) return c.req.param('projectId') === projectId;
  return c.req.param('id') === projectId && c.req.method !== 'DELETE';
}

/**
 * For the few actions a token must not do, however strong its owner is: making more credentials,
 * managing admins, and showing a secret.
 */
export async function requireBrowserSession<Path extends string>(
  c: Context<{ Bindings: Env; Variables: Variables }, Path>,
  next: Next,
) {
  if (c.get('apiToken')) throw new AuthorizationError('This action needs a signed-in admin, not an API token');
  await next();
}

/** The API token of a call. Any other Authorization header is left to the cookie path, as before. */
function bearerApiToken(header: string | undefined): string | null {
  const match = /^Bearer\s+(\S+)$/i.exec(header ?? '');
  return match?.[1].startsWith(API_TOKEN_PREFIX) ? match[1] : null;
}

/**
 * Check admin role middleware
 */
export function requireRole(...roles: string[]) {
  return async <Path extends string>(c: Context<{ Bindings: Env; Variables: Variables }, Path>, next: Next) => {
    const admin = c.get('admin');

    if (!admin) {
      throw new AuthenticationError('Admin authentication required');
    }

    // holdToTenant has let in only what is theirs, so an admin of a tenant is in charge of all of it.
    const inCharge = Boolean(admin.tenantId) && admin.role === 'admin';
    if (!inCharge && !roles.includes(admin.role)) {
      throw new AuthorizationError('Insufficient permissions');
    }

    await next();
  };
}

/**
 * Helper to get cookie value
 */
function getCookie(request: Request, name: string): string | undefined {
  const cookieHeader = request.headers.get('Cookie');
  if (!cookieHeader) return undefined;

  const cookies = cookieHeader.split(';').map(c => c.trim());
  for (const cookie of cookies) {
    const [key, value] = cookie.split('=');
    if (key === name) {
      return value;
    }
  }
  return undefined;
}