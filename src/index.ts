import { sessionUser } from './utils/session-user';
import { Context, Hono } from 'hono';
import type { Env, Project, Variables } from './types';
import { corsMiddleware } from './middleware/cors';
import { errorHandler } from './middleware/error-handler';
import { authMiddleware } from './middleware/auth';
import { adminAuthMiddleware, requireBrowserSession, requireRole } from './middleware/admin-auth';
import { serviceAuthMiddleware } from './middleware/service-auth';
import { serveMcp } from './mcp/server';

// Services
import { projectService } from './services/project-service';
import { tenantService } from './services/tenant-service';
import { authService } from './services/auth-service';
import { adminAuthService } from './services/admin-auth-service';
import { adminBootstrapService } from './services/admin-bootstrap-service';
import { adminApiTokenService } from './services/admin-api-token-service';
import { adminCliLoginService } from './services/admin-cli-login-service';
import {
  adminGoogleService,
  GOOGLE_LOGIN_COOKIE,
  GoogleLoginRefused,
  isGoogleLoginConfigured,
  isPasswordLoginAllowed,
  isPasswordServiceAccount,
} from './services/admin-google-service';
import { oauthService } from './services/oauth-service';
import { appleService } from './services/apple-service';
import { googleService } from './services/google-service';
import { auditService } from './services/audit-service';
import { userService } from './services/user-service';
import { providerIdentityService } from './services/provider-identity-service';
import { supabaseImportService } from './services/supabase-import-service';
import { passwordResetService } from './services/password-reset-service';
import { emailService } from './services/email-service';
import { emailConfirmationService } from './services/email-confirmation-service';
import { rateLimitService } from './services/rate-limit-service';
import { accountService } from './services/account-service';
import { SystemSettingsService } from './services/system-settings-service';
import { EmailProviderService } from './services/email-provider-service';
import { EmailTemplateService } from './services/email-template-service';
import {
  formatUserListRow,
  formatUserDetailRow,
  changeUserStatus,
  initiateAdminPasswordReset,
  resendVerificationEmail,
} from './services/admin-user-service';

// Validation
import {
  validate,
  registerSchema,
  loginSchema,
  appleSignInSchema,
  googleSignInSchema,
  createProjectSchema,
  createTenantSchema,
  updateTenantSchema,
  updateProjectSchema,
  updateOAuthProviderSchema,
  createApiTokenSchema,
  updateAdminUserSchema,
  adminLoginSchema,
  validateSupabaseCredentialsSchema,
  importFromSupabaseSchema,
  getImportPreviewSchema,
  forgotPasswordSchema,
  completeAdminBootstrapSchema,
  approveCliSchema,
  redeemCliCodeSchema,
  resetPasswordSchema,
  setPasswordSchema,
  changeEmailSchema,
  disconnectProviderSchema,
  linkGoogleSchema,
  deleteAccountSchema,
  serviceUserStatusSchema
} from './utils/validation';
import { sendTestEmail } from './services/test-email-service';
import { getIpAddress, getUserAgent } from './utils/helpers';
import { initializeDatabase } from './utils/setup';
import {
  adminUserView,
  emailProviderView,
  oauthProviderView,
  projectView,
  tenantView,
  restoreMaskedSecrets,
} from './utils/admin-responses';
import { AuthenticationError, AuthorizationError, BadRequestError, NotFoundError } from './utils/errors';
import { createBootstrapToken, verifyBootstrapToken } from './utils/oauth-security';

/**
 * The body of a route that checks its own fields, one by one. Hono 5 reads a body as unknown; these
 * routes were written for the any of hono 4 and keep it until each one gets a schema.
 */
type UncheckedBody = any;

/** The body of an email template, as the template service takes it. */
type TemplateBody = Parameters<EmailTemplateService['createOrUpdateTemplate']>[2];

/**
 * The body of a request, which every route takes as one JSON object. Text that is no JSON, and JSON
 * that is no object (null, a string, a number, an array), is the client's mistake: it gets a 400.
 */
async function parseJsonBody<T = UncheckedBody>(c: { req: { json(): Promise<unknown> } }): Promise<T> {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    throw new BadRequestError('Invalid JSON body');
  }
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    throw new BadRequestError('Request body must be a JSON object');
  }
  return body as T;
}

function cookieValue(request: Request, name: string): string | undefined {
  return request.headers.get('Cookie')?.match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`))?.[1];
}

// Initialize Hono app
const app = new Hono<{ Bindings: Env; Variables: Variables }>();

// ============================================================
// THE PUBLIC PAGE - site/, at buildingis.art/auth/
// ============================================================

// Before the middleware, because the page needs neither CORS nor the database.
app.get('/auth', (c) => c.redirect('/auth/'));
app.get('/auth/*', async (c) => {
  const url = new URL(c.req.url);
  const file = new URL(url.pathname.replace(/^\/auth/, '/site'), url.origin);
  const response = await c.env.ASSETS.fetch(new Request(file, c.req.raw));
  // The assets lead index.html to its folder, by a path that only they know.
  return response.headers.has('Location') ? c.redirect('/auth/') : response;
});

// Global middleware
app.use('*', corsMiddleware);
app.onError(errorHandler);
app.use('/api/auth/calisthenics_care/*', async (c, next) => {
  await next();
  c.header('Cache-Control', 'private, no-store');
});

// Database initialization middleware
let dbInitialized = false;
app.use('*', async (c, next) => {
  if (!dbInitialized) {
    try {
      await initializeDatabase(c.env);
      if (c.env.AUTH_BOOTSTRAP_SECRET) {
        const superAdmin = await c.env.DB.prepare("SELECT 1 FROM admin_users WHERE role = 'super_admin' LIMIT 1").first();
        if (!superAdmin) {
          const token = await createBootstrapToken(c.env.AUTH_BOOTSTRAP_SECRET);
          console.warn(`No super_admin exists. Bootstrap once at ${new URL(`/api/admin/bootstrap?token=${token}`, c.req.url).toString()}`);
        }
      }
      dbInitialized = true;
    } catch (e) {
      console.error('Failed to initialize database:', e);
      // We don't block the request here, but subsequent DB operations might fail
    }
  }
  await next();
});

// ============================================================
// ROOT HANDLER
// ============================================================
// Redirect root to admin panel
app.get('/', (c) => {
  return c.redirect('/admin/', 302);
});

// ============================================================
// HEALTH CHECK
// ============================================================

app.get('/health', (c) => {
  return c.json({ status: 'ok', service: 'auth', timestamp: new Date().toISOString() });
});

// ============================================================
// MCP - the routes of this service as tools for agents. Setup: docs/MCP.md
// ============================================================

app.all('/mcp', (c) => serveMcp(c.req.raw, c.env, (request) => app.fetch(request, c.env)));

// ============================================================
// ADMIN UI - Serve static assets from /admin
// ============================================================

app.get('/admin/*', async (c) => {
  if (!c.env.ASSETS) {
    return c.text('Admin UI not configured', 404);
  }

  const url = new URL(c.req.url);
  let path = url.pathname;

  // Remove /admin prefix to get the actual file path in the dist folder
  const assetPath = path.replace(/^\/admin/, '') || '/';

  // Create a new request with the modified path
  const assetRequest = new Request(new URL(assetPath, url.origin), c.req.raw);
  let response = await c.env.ASSETS.fetch(assetRequest);

  // If not found, serve the page of the UI, which does its own routing. Ask for "/" and not for
  // "/index.html": that one is answered with a redirect, and the browser would lose its path and query.
  if (response.status === 404) {
    const indexRequest = new Request(new URL('/', url.origin), c.req.raw);
    response = await c.env.ASSETS.fetch(indexRequest);
  }

  return response;
});

// Redirect /admin to /admin/
app.get('/admin', (c) => {
  return c.redirect('/admin/');
});

// ============================================================
// ADMIN API ROUTES
// ============================================================

/** Give the browser its admin session and the CSRF token that goes with it. */
function setAdminSession(c: Context<{ Bindings: Env; Variables: Variables }>, sessionToken: string): string {
  const csrfToken = crypto.randomUUID();
  c.header('Set-Cookie', `admin_session=${encodeURIComponent(sessionToken)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=28800`, { append: true });
  c.header('Set-Cookie', `admin_csrf=${encodeURIComponent(csrfToken)}; Path=/; Secure; SameSite=Lax; Max-Age=28800`, { append: true });
  return csrfToken;
}

const passwordLoginOff = () => new AuthorizationError('Password login is switched off. Sign in with Google.');

function assertPasswordLogin(env: Env): void {
  if (!isPasswordLoginAllowed(env)) throw passwordLoginOff();
}

// The ways to sign in that the login page offers
app.get('/api/admin/login-options', (c) => {
  return c.json({
    success: true,
    data: { google: isGoogleLoginConfigured(c.env), password: isPasswordLoginAllowed(c.env) },
  });
});

const googleCallbackUrl = (requestUrl: string) => new URL('/api/admin/google/callback', requestUrl).toString();

// Leave for Google
app.get('/api/admin/google/start', async (c) => {
  c.header('Cache-Control', 'no-store');
  try {
    const { url, cookie } = await adminGoogleService.start(c.env, googleCallbackUrl(c.req.url));
    c.header('Set-Cookie', `${GOOGLE_LOGIN_COOKIE}=${cookie}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=600`);
    return c.redirect(url);
  } catch (error) {
    if (!(error instanceof GoogleLoginRefused)) throw error;
    return c.redirect(`/admin/login?error=${error.reason}`);
  }
});

// Come back from Google. The browser is here on its own, so every answer is a page and not JSON.
app.get('/api/admin/google/callback', async (c) => {
  const ipAddress = getIpAddress(c.req.raw);
  const userAgent = getUserAgent(c.req.raw);
  c.header('Cache-Control', 'no-store');
  c.header('Set-Cookie', `${GOOGLE_LOGIN_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`);

  try {
    const admin = await adminGoogleService.finish(
      c.env,
      { code: c.req.query('code'), state: c.req.query('state'), error: c.req.query('error') },
      cookieValue(c.req.raw, GOOGLE_LOGIN_COOKIE),
      googleCallbackUrl(c.req.url),
    );
    const { sessionToken } = await adminAuthService.startSession(c.env, admin, 'google', ipAddress, userAgent);
    setAdminSession(c, sessionToken);
    return c.redirect('/admin/login?signed_in=google');
  } catch (error) {
    if (!(error instanceof GoogleLoginRefused)) throw error;
    if (error.reason === 'google_no_admin') {
      await auditService.logEvent(c.env, {
        eventType: 'admin_action',
        eventStatus: 'failure',
        ipAddress,
        userAgent,
        eventData: { action: 'google_login_refused', reason: error.reason },
      });
    }
    return c.redirect(`/admin/login?error=${error.reason}`);
  }
});

// Admin login
app.post('/api/admin/login', async (c) => {
  const body = await parseJsonBody(c);
  const data = validate(adminLoginSchema, body);
  const open = isPasswordLoginAllowed(c.env);
  if (!open && !isPasswordServiceAccount(c.env, data.email)) throw passwordLoginOff();

  const ipAddress = getIpAddress(c.req.raw);
  const userAgent = getUserAgent(c.req.raw);

  const { sessionToken, admin } = await adminAuthService
    .adminLogin(c.env, data.email, data.password, ipAddress, userAgent)
    .catch((error) => {
      // With passwords off, a wrong password must not give away which address is a service account.
      throw !open && error instanceof AuthenticationError ? passwordLoginOff() : error;
    });

  const csrfToken = setAdminSession(c, sessionToken);

  return c.json({
    success: true,
    data: {
      admin: {
        id: admin.id,
        email: admin.email,
        displayName: admin.displayName,
        role: admin.role,
        tenant: tenantView(admin.tenantId ? await tenantService.get(c.env, admin.tenantId) : undefined),
      },
      csrfToken,
    },
  });
});

// Initial super-admin bootstrap is protected by a Wrangler secret rather than
// an admin session, because no privileged account exists yet. It is disabled
// permanently once a super_admin exists.
app.post('/api/admin/bootstrap', async (c) => {
  const result = await adminBootstrapService.issueSetupUrl(
    c.env,
    c.env.AUTH_BOOTSTRAP_SECRET,
    c.req.header('X-Auth-Bootstrap-Secret'),
    new URL(c.req.url).origin,
  );
  return c.json({ success: true, data: result });
});

app.post('/api/admin/bootstrap/complete', async (c) => {
  const body = await parseJsonBody(c);
  // With password login switched off, the first admin signs in with Google and has no password to choose.
  const schema = isPasswordLoginAllowed(c.env)
    ? completeAdminBootstrapSchema
    : completeAdminBootstrapSchema.omit({ password: true });
  const data = validate(schema as typeof completeAdminBootstrapSchema, body);
  const admin = await adminBootstrapService.completeSetup(
    c.env,
    c.env.AUTH_BOOTSTRAP_SECRET,
    c.req.header('X-Auth-Bootstrap-Secret'),
    data,
  );
  return c.json({ success: true, data: admin }, 201);
});

// Admin logout
app.post('/api/admin/logout', adminAuthMiddleware, async (c) => {
  const sessionToken = c.req.raw.headers.get('Cookie')?.match(/(?:^|;\s*)admin_session=([^;]+)/)?.[1] || '';
  await adminAuthService.adminLogout(c.env, sessionToken);

  c.header('Set-Cookie', 'admin_session=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0');
  c.header('Set-Cookie', 'admin_csrf=; Path=/; Secure; SameSite=Lax; Max-Age=0', { append: true });

  return c.json({ success: true, message: 'Logged out successfully' });
});

// Who is calling, and with which token if it is not a browser
app.get('/api/admin/whoami', adminAuthMiddleware, async (c) => {
  const { id, email, displayName, role } = c.get('admin');
  return c.json({
    success: true,
    data: { admin: { id, email, displayName, role, tenant: tenantView(c.get('tenant')) }, token: c.get('apiToken') ?? null },
  });
});

// List API tokens: an admin's own, or everybody's for a super admin
app.get('/api/admin/tokens', adminAuthMiddleware, async (c) => {
  const admin = c.get('admin');
  const tokens = await adminApiTokenService.list(c.env, admin.role === 'super_admin' ? undefined : admin.id);
  return c.json({ success: true, data: tokens, total: tokens.length });
});

// Create an API token. Its value is in this answer and can never be read again.
app.post('/api/admin/tokens', adminAuthMiddleware, requireBrowserSession, async (c) => {
  const data = validate(createApiTokenSchema, await parseJsonBody(c));
  const token = await adminApiTokenService.create(c.env, c.get('admin'), data);
  c.header('Cache-Control', 'no-store');
  return c.json({ success: true, data: token, message: 'Save this token now. It will not be shown again.' }, 201);
});

// An admin approves the CLI in the browser. The answer is a code and not the token, because it travels through
// the address bar.
app.post('/api/admin/cli/approve', adminAuthMiddleware, requireBrowserSession, async (c) => {
  const data = validate(approveCliSchema, await parseJsonBody(c));
  c.header('Cache-Control', 'no-store');
  return c.json({ success: true, data: await adminCliLoginService.approve(c.env, c.get('admin'), data) }, 201);
});

// The CLI trades the code for its token. The code and the secret of the CLI are the credential.
app.post('/api/admin/cli/token', async (c) => {
  const { code, verifier } = validate(redeemCliCodeSchema, await parseJsonBody(c));
  c.header('Cache-Control', 'no-store');
  return c.json({ success: true, data: await adminCliLoginService.redeem(c.env, code, verifier) }, 201);
});

// End the token this call was made with
app.delete('/api/admin/tokens/current', adminAuthMiddleware, async (c) => {
  const token = c.get('apiToken');
  if (!token) throw new BadRequestError('This call was not made with an API token');
  await adminApiTokenService.revoke(c.env, token.id, token.adminUserId);
  return c.json({ success: true, message: 'Token revoked' });
});

// End any of your tokens, or anybody's for a super admin
app.delete('/api/admin/tokens/:id', adminAuthMiddleware, requireBrowserSession, async (c) => {
  const admin = c.get('admin');
  const ownerId = admin.role === 'super_admin' ? undefined : admin.id;
  await adminApiTokenService.revoke(c.env, c.req.param('id'), admin.id, ownerId);
  return c.json({ success: true, message: 'Token revoked' });
});

// List projects
app.get('/api/admin/projects', adminAuthMiddleware, requireRole('super_admin', 'admin', 'viewer'), async (c) => {
  const environment = c.req.query('environment');
  const enabled = c.req.query('enabled');
  const search = c.req.query('search');

  const found = await projectService.listProjects(c.env, {
    environment,
    enabled: enabled ? enabled === 'true' : undefined,
    search,
    tenantId: c.get('admin').tenantId ?? undefined,
  });
  // A token limited to one project sees that project only.
  const onlyProject = c.get('apiToken')?.projectId;
  const projects = onlyProject ? found.filter(project => project.id === onlyProject) : found;

  return c.json({
    success: true,
    data: projects.map(projectView),
    total: projects.length,
  });
});

// Create project
app.post('/api/admin/projects', adminAuthMiddleware, requireRole('super_admin'), async (c) => {
  const body = await parseJsonBody(c);
  const data = validate(createProjectSchema, body);
  const admin = c.get('admin');

  const tenantId = await tenantService.forNewProject(c.env, admin, data.tenantId);
  const project = await projectService.createProject(c.env, { ...data, tenantId }, admin.id);

  return c.json({
    success: true,
    data: projectView(project),
    message: 'Project created successfully',
  });
});

// Get project
app.get('/api/admin/projects/:id', adminAuthMiddleware, requireRole('super_admin', 'admin', 'viewer'), async (c) => {
  const id = c.req.param('id');
  const project = await projectService.getProject(c.env, id);

  if (!project) {
    return c.json({ success: false, error: 'Project not found' }, 404);
  }

  return c.json({ success: true, data: projectView(project) });
});

// Show the JWT secret of a project. A POST, so that it is never cached or followed as a link.
app.post('/api/admin/projects/:id/jwt-secret/reveal', adminAuthMiddleware, requireRole('super_admin', 'admin'), requireBrowserSession, async (c) => {
  const id = c.req.param('id');
  const project = await projectService.getProject(c.env, id);
  if (!project) throw new NotFoundError('Project not found');

  await auditService.logEvent(c.env, {
    projectId: id,
    eventType: 'admin_action',
    adminUserId: c.get('admin').id,
    ipAddress: getIpAddress(c.req.raw),
    userAgent: getUserAgent(c.req.raw),
    eventData: { action: 'jwt_secret_revealed' },
  });

  c.header('Cache-Control', 'no-store');
  return c.json({ success: true, data: { jwtSecret: project.jwtSecret } });
});

// Update project
app.put('/api/admin/projects/:id', adminAuthMiddleware, requireRole('super_admin', 'admin'), async (c) => {
  const id = c.req.param('id');
  const data = validate(updateProjectSchema, await parseJsonBody(c));
  if (Object.keys(data).length === 0) throw new BadRequestError('Nothing to update');
  const admin = c.get('admin');

  const project = await projectService.updateProject(c.env, id, data as Partial<Project>, admin.id);

  return c.json({
    success: true,
    data: projectView(project),
    message: 'Project updated successfully',
  });
});

// Delete project
app.delete('/api/admin/projects/:id', adminAuthMiddleware, requireRole('super_admin'), async (c) => {
  const id = c.req.param('id');
  const admin = c.get('admin');

  await projectService.deleteProject(c.env, id, admin.id);

  return c.json({
    success: true,
    message: 'Project deleted successfully',
  });
});

// Configure OAuth provider
app.post('/api/admin/projects/:id/oauth', adminAuthMiddleware, requireRole('super_admin'), async (c) => {
  const projectId = c.req.param('id');
  const body = await parseJsonBody(c);

  const provider = await oauthService.configureProvider(c.env, {
    ...body,
    projectId,
  });

  return c.json({
    success: true,
    data: oauthProviderView(provider),
    message: 'OAuth provider configured successfully',
  });
});

// Get audit logs
app.get('/api/admin/audit-logs', adminAuthMiddleware, requireRole('super_admin', 'admin'), async (c) => {
  // A token limited to one project reads the log of that project, whatever it asks for.
  const projectId = c.get('apiToken')?.projectId ?? c.req.query('projectId');
  const eventType = c.req.query('eventType');
  const limit = parseInt(c.req.query('limit') || '50');
  const since = c.req.query('since');
  if (since && Number.isNaN(Date.parse(since))) throw new BadRequestError('since is a time, such as 2026-01-31T12:00:00Z');

  const logs = await auditService.getAuditLogs(c.env, {
    projectId,
    tenantId: c.get('admin').tenantId ?? undefined,
    eventType,
    limit,
    // The log keeps its times as "2026-01-31 12:00:00", in UTC.
    startDate: since && new Date(since).toISOString().slice(0, 19).replace('T', ' '),
  });

  return c.json({
    success: true,
    data: logs,
    total: logs.length,
  });
});

// ============================================================
// TENANTS ROUTES - the customers of the service
// ============================================================

app.get('/api/admin/tenants', adminAuthMiddleware, requireRole('super_admin'), async (c) => {
  const data = await tenantService.list(c.env);
  return c.json({ success: true, data, total: data.length });
});

app.post('/api/admin/tenants', adminAuthMiddleware, requireRole('super_admin'), requireBrowserSession, async (c) => {
  const data = validate(createTenantSchema, await parseJsonBody(c));
  const tenant = await tenantService.create(c.env, data, c.get('admin').id);
  return c.json({ success: true, data: tenant, message: 'Tenant created' }, 201);
});

app.put('/api/admin/tenants/:id', adminAuthMiddleware, requireRole('super_admin'), requireBrowserSession, async (c) => {
  const data = validate(updateTenantSchema, await parseJsonBody(c));
  if (Object.keys(data).length === 0) throw new BadRequestError('Nothing to update');
  const tenant = await tenantService.update(c.env, c.req.param('id'), data, c.get('admin').id);
  return c.json({ success: true, data: tenant, message: 'Tenant updated' });
});

// ============================================================
// ADMIN USERS ROUTES
// ============================================================

// List admin users
app.get('/api/admin/users', adminAuthMiddleware, requireRole('super_admin'), async (c) => {
  const admins = await adminAuthService.listAdminUsers(c.env);

  return c.json({
    success: true,
    data: admins.map(admin => ({
      id: admin.id,
      email: admin.email,
      displayName: admin.displayName,
      role: admin.role,
      enabled: admin.enabled,
      lastLoginAt: admin.lastLoginAt,
      createdAt: admin.createdAt,
      googleLinked: Boolean(admin.googleSub),
      tenantId: admin.tenantId,
    })),
  });
});

// Create admin user
app.post('/api/admin/users', adminAuthMiddleware, requireRole('super_admin'), requireBrowserSession, async (c) => {
  const body = await parseJsonBody(c);

  // Somebody who can come in with Google needs no password, and gets none while passwords are off.
  const password = isPasswordLoginAllowed(c.env) ? body.password : undefined;
  if (!password && isPasswordLoginAllowed(c.env) && !isGoogleLoginConfigured(c.env)) {
    throw new BadRequestError('Password is required');
  }

  const admin = await adminAuthService.createAdminUser(c.env, {
    email: body.email,
    password,
    displayName: body.displayName,
    role: body.role || 'admin',
    tenantId: body.tenantId || undefined,
  });

  return c.json({
    success: true,
    data: {
      id: admin.id,
      email: admin.email,
      displayName: admin.displayName,
      role: admin.role,
      tenantId: admin.tenantId,
    },
    message: 'Admin user created successfully',
  });
});

// Update admin user
app.put('/api/admin/users/:id', adminAuthMiddleware, requireRole('super_admin'), requireBrowserSession, async (c) => {
  const id = c.req.param('id');
  const data = validate(updateAdminUserSchema, await parseJsonBody(c));
  if (Object.keys(data).length === 0) throw new BadRequestError('Nothing to update');

  const admin = await adminAuthService.updateAdminUser(c.env, id, data);

  return c.json({
    success: true,
    data: adminUserView(admin),
    message: 'Admin user updated successfully',
  });
});

// Change admin password
app.post('/api/admin/users/:id/change-password', adminAuthMiddleware, requireBrowserSession, async (c) => {
  assertPasswordLogin(c.env);
  const id = c.req.param('id');
  const body = await parseJsonBody(c);
  const currentAdmin = c.get('admin');

  // Ensure user can only change their own password unless they are super_admin
  // But usually password change requiring current password is a self-service action.
  // If super_admin resets password, they usually don't need current password.
  // The requirement is "existing password" which implies self-service.
  // Let's enforce that id matches currentAdmin.id for now, or allow super_admin to override?
  // The prompt implies the user is editing a user. "when editing a admin user ... change password with existing password".
  // This implies editing ANY user. But usually you don't know other user's password.
  // If I am editing another user, I shouldn't need THEIR existing password to reset it.
  // I should just set a new password.
  // However, the prompt says "existing password", "new password", "retype new password".
  // This specific flow (requiring existing password) is typically for changing YOUR OWN password.
  // If I edit ANOTHER user, I usually just "Set new password".
  // Let's assume this flow is for changing your own password OR the prompt meant "when I edit MY user" or generic "Edit User".
  // But if I edit another user, I can't provide "existing password".
  // So I will implement this endpoint to REQUIRE current password, which implicitly means it works for:
  // 1. Yourself (you know your password)
  // 2. Someone else IF you know their password (unlikely/bad practice)

  // So if the ID is different from currentAdmin.id, and we enforce currentPassword, it's weird.
  // But let's stick to the implementation in service: it checks currentPassword.

  await adminAuthService.changeAdminPassword(c.env, id, body.currentPassword, body.newPassword);

  return c.json({
    success: true,
    message: 'Password changed successfully',
  });
});

// Delete admin user
app.delete('/api/admin/users/:id', adminAuthMiddleware, requireRole('super_admin'), requireBrowserSession, async (c) => {
  const id = c.req.param('id');
  const currentAdmin = c.get('admin');

  // Prevent self-deletion
  if (id === currentAdmin.id) {
    return c.json({
      success: false,
      error: 'Cannot delete your own account',
    }, 400 as any);
  }

  // For now, we'll disable the admin user instead of deleting
  await adminAuthService.updateAdminUser(c.env, id, { enabled: false });

  return c.json({
    success: true,
    message: 'Admin user disabled successfully',
  });
});

// ============================================================
// PROJECT USERS ROUTES
// ============================================================

// List users in a project
app.get('/api/admin/projects/:projectId/users', adminAuthMiddleware, requireRole('super_admin', 'admin', 'viewer'), async (c) => {
  const projectId = c.req.param('projectId');
  const limit = parseInt(c.req.query('limit') || '10');
  const offset = parseInt(c.req.query('offset') || '0');
  const search = c.req.query('search') || undefined;
  const status = c.req.query('status') || undefined;

  const project = await projectService.getProject(c.env, projectId);
  if (!project) {
    return c.json({ success: false, error: 'Project not found' }, 404 as any);
  }

  // Push search + pagination down to SQL so total reflects the same
  // filter set as the page (and we don't load the whole table just to
  // filter in JS).
  const users = await userService.listUsers(c.env, project.userTableName, {
    limit,
    offset,
    search,
    status,
  });
  const total = await userService.countUsers(c.env, project.userTableName, status, search);

  // The ways in of every member on the page, in one query.
  const identities = await providerIdentityService.listForUsers(
    c.env,
    projectId,
    users.map(user => user.id),
  );

  const rows = users.map(user => formatUserListRow(user, identities.get(user.id) ?? []));

  return c.json({
    success: true,
    data: rows,
    total,
  });
});

// Create user in project
app.post('/api/admin/projects/:projectId/users', adminAuthMiddleware, requireRole('super_admin', 'admin'), async (c) => {
  const projectId = c.req.param('projectId');
  const body = await parseJsonBody(c);

  const project = await projectService.getProject(c.env, projectId);
  if (!project) {
    return c.json({ success: false, error: 'Project not found' }, 404 as any);
  }

  const user = await userService.createUser(c.env, project.userTableName, {
    email: body.email,
    password: body.password,
    passwordHash: body.password ? await import('./utils/crypto').then(m => m.hashPassword(body.password)) : undefined,
    displayName: body.displayName || `${body.firstName || ''} ${body.lastName || ''}`.trim(),
  });

  return c.json({
    success: true,
    data: formatUserDetailRow(user, await providerIdentityService.list(c.env, projectId, user.id)),
    message: 'User created successfully',
  });
});

// Update user in project
app.put('/api/admin/projects/:projectId/users/:userId', adminAuthMiddleware, requireRole('super_admin', 'admin'), async (c) => {
  const projectId = c.req.param('projectId');
  const userId = c.req.param('userId');
  const body = await parseJsonBody(c);

  const project = await projectService.getProject(c.env, projectId);
  if (!project) {
    return c.json({ success: false, error: 'Project not found' }, 404 as any);
  }

  // Only allow updating specific fields
  const updates: any = {};
  if (body.displayName !== undefined) updates.displayName = body.displayName;
  if (body.email !== undefined) updates.email = body.email;
  if (body.status !== undefined) updates.status = body.status;
  if (body.emailVerified !== undefined) updates.emailVerified = body.emailVerified;
  if (body.password !== undefined && body.password.trim() !== '') {
    // Only update password if provided and not empty
    updates.passwordHash = await import('./utils/crypto').then(m => m.hashPassword(body.password));
  }

  const user = await userService.updateUser(c.env, project.userTableName, userId, updates);

  return c.json({
    success: true,
    data: formatUserDetailRow(user, await providerIdentityService.list(c.env, projectId, userId)),
    message: 'User updated successfully',
  });
});

// Delete user from project
app.delete('/api/admin/projects/:projectId/users/:userId', adminAuthMiddleware, requireRole('super_admin', 'admin'), async (c) => {
  const projectId = c.req.param('projectId');
  const userId = c.req.param('userId');

  const project = await projectService.getProject(c.env, projectId);
  if (!project) {
    return c.json({ success: false, error: 'Project not found' }, 404 as any);
  }

  await userService.deleteUser(c.env, project.userTableName, userId);

  return c.json({
    success: true,
    message: 'User deleted successfully',
  });
});

// Get a single user (A2)
app.get('/api/admin/projects/:projectId/users/:userId', adminAuthMiddleware, requireRole('super_admin', 'admin', 'viewer'), async (c) => {
  const projectId = c.req.param('projectId');
  const userId = c.req.param('userId');

  const project = await projectService.getProject(c.env, projectId);
  if (!project) {
    return c.json({ success: false, error: 'Project not found' }, 404 as any);
  }

  const user = await userService.getUserById(c.env, project.userTableName, userId);
  if (!user) {
    return c.json({ success: false, error: 'User not found' }, 404 as any);
  }

  const identities = await providerIdentityService.list(c.env, projectId, userId);
  return c.json({
    success: true,
    data: formatUserDetailRow(user, identities),
  });
});

// Change user status (A3)
app.patch('/api/admin/projects/:projectId/users/:userId/status', adminAuthMiddleware, requireRole('super_admin', 'admin'), async (c) => {
  const projectId = c.req.param('projectId');
  const userId = c.req.param('userId');
  const body = await parseJsonBody(c);
  const status = body?.status;
  const reason = typeof body?.reason === 'string' ? body.reason : undefined;

  if (status !== 'active' && status !== 'suspended') {
    return c.json({ success: false, error: 'status must be "active" or "suspended"' }, 400 as any);
  }

  const project = await projectService.getProject(c.env, projectId);
  if (!project) {
    return c.json({ success: false, error: 'Project not found' }, 404 as any);
  }

  try {
    const row = await changeUserStatus(c.env, projectId, project.userTableName, userId, {
      status,
      reason,
    });
    return c.json({ success: true, data: row });
  } catch (err: any) {
    if (err?.statusCode === 404) {
      return c.json({ success: false, error: 'User not found' }, 404 as any);
    }
    if (err?.statusCode === 400) {
      return c.json({ success: false, error: err.message }, 400 as any);
    }
    throw err;
  }
});

// Admin-initiated password reset (A4)
app.post('/api/admin/projects/:projectId/users/:userId/reset-password', adminAuthMiddleware, requireRole('super_admin', 'admin'), async (c) => {
  const projectId = c.req.param('projectId');
  const userId = c.req.param('userId');
  const admin = c.get('admin');

  const project = await projectService.getProject(c.env, projectId);
  if (!project) {
    return c.json({ success: false, error: 'Project not found' }, 404 as any);
  }

  try {
    const result = await initiateAdminPasswordReset(
      c.env,
      projectId,
      project.userTableName,
      userId,
      {
        ipAddress: getIpAddress(c.req.raw),
        userAgent: getUserAgent(c.req.raw),
        adminUserId: admin.id,
      }
    );
    return c.json({ success: true, data: result });
  } catch (err: any) {
    if (err?.statusCode === 404) {
      return c.json({ success: false, error: 'User not found' }, 404 as any);
    }
    throw err;
  }
});

// Resend verification email
app.post('/api/admin/projects/:projectId/users/:userId/resend-verification', adminAuthMiddleware, requireRole('super_admin', 'admin'), async (c) => {
  const projectId = c.req.param('projectId');
  const userId = c.req.param('userId');

  // The same function backs the service's route, so the two behave the same way: the address is held
  // to the same limit, and a confirmed address is refused the same way.
  const outcome = await resendVerificationEmail(c.env, projectId, userId, {
    ipAddress: getIpAddress(c.req.raw),
    userAgent: getUserAgent(c.req.raw),
  });

  if (!outcome.sent) {
    return c.json({ success: false, error: 'Email is already verified' }, 400 as any);
  }

  return c.json({
    success: true,
    message: 'Verification email sent successfully',
  });
});

// ============================================================
// SUPABASE IMPORT ROUTES
// ============================================================

// Validate Supabase credentials
app.post('/api/admin/projects/:projectId/import-supabase/validate', adminAuthMiddleware, requireRole('super_admin'), async (c) => {
  const body = await parseJsonBody(c);
  const data = validate(validateSupabaseCredentialsSchema, body);

  const result = await supabaseImportService.validateSupabaseCredentials(
    data.supabaseUrl,
    data.supabaseServiceKey
  );

  return c.json({
    success: result.valid,
    data: result.valid ? { userCount: result.userCount } : undefined,
    error: result.error,
  });
});

// Get import preview
app.post('/api/admin/projects/:projectId/import-supabase/preview', adminAuthMiddleware, requireRole('super_admin'), async (c) => {
  const body = await parseJsonBody(c);
  const data = validate(getImportPreviewSchema, body);

  const preview = await supabaseImportService.getImportPreview(
    data.supabaseUrl,
    data.supabaseServiceKey,
    data.limit
  );

  return c.json({
    success: true,
    data: preview,
  });
});

// Import from Supabase
app.post('/api/admin/projects/:projectId/import-supabase', adminAuthMiddleware, requireRole('super_admin'), async (c) => {
  const projectId = c.req.param('projectId');
  const body = await parseJsonBody(c);
  const data = validate(importFromSupabaseSchema, body);

  // Get project
  const project = await projectService.getProject(c.env, projectId);
  if (!project) {
    return c.json({ success: false, error: 'Project not found' }, 404 as any);
  }

  // Import users
  const result = await supabaseImportService.importUsers(
    c.env,
    projectId,
    project.userTableName,
    data.supabaseUrl,
    data.supabaseServiceKey,
    data.options || {}
  );

  return c.json({
    success: true,
    data: result,
  });
});

// ============================================================
// OAUTH PROVIDERS ROUTES
// ============================================================

// List OAuth providers for a project
app.get('/api/admin/projects/:projectId/oauth', adminAuthMiddleware, requireRole('super_admin', 'admin'), async (c) => {
  const projectId = c.req.param('projectId');

  const providers = await oauthService.listProviders(c.env, projectId);

  return c.json({
    success: true,
    data: providers.map(oauthProviderView),
  });
});

// Update OAuth provider
app.put('/api/admin/projects/:projectId/oauth/:providerId', adminAuthMiddleware, requireRole('super_admin'), async (c) => {
  const projectId = c.req.param('projectId');
  const providerId = c.req.param('providerId');
  const data = validate(updateOAuthProviderSchema, await parseJsonBody(c));
  if (Object.keys(data).length === 0) throw new BadRequestError('Nothing to update');

  const provider = await oauthService.updateProvider(c.env, projectId, providerId, data);

  return c.json({
    success: true,
    data: oauthProviderView(provider),
    message: 'OAuth provider updated successfully',
  });
});

// Delete OAuth provider
app.delete('/api/admin/projects/:projectId/oauth/:providerId', adminAuthMiddleware, requireRole('super_admin'), async (c) => {
  const projectId = c.req.param('projectId');
  const providerId = c.req.param('providerId');

  await oauthService.deleteProvider(c.env, projectId, providerId);

  return c.json({
    success: true,
    message: 'OAuth provider deleted successfully',
  });
});

// ============================================================
// SETTINGS ROUTES
// ============================================================

app.get('/api/admin/settings', adminAuthMiddleware, requireRole('super_admin', 'admin'), async (c) => {
  const settingsService = new SystemSettingsService(c.env.DB);
  const settings = await settingsService.getSettings();
  return c.json({ success: true, data: settings });
});

app.put('/api/admin/settings', adminAuthMiddleware, requireRole('super_admin'), async (c) => {
  const body = await parseJsonBody(c);
  const settingsService = new SystemSettingsService(c.env.DB);

  for (const [key, value] of Object.entries(body)) {
    await settingsService.updateSetting(key, value);
  }

  const settings = await settingsService.getSettings();
  return c.json({ success: true, data: settings, message: 'Settings updated' });
});

// ============================================================
// EMAIL PROVIDER ROUTES
// ============================================================

app.get('/api/admin/email-providers', adminAuthMiddleware, requireRole('super_admin', 'admin'), async (c) => {
  const providerService = new EmailProviderService(c.env.DB);
  const providers = await providerService.getProviders();
  return c.json({ success: true, data: providers.map(emailProviderView) });
});

app.post('/api/admin/email-providers', adminAuthMiddleware, requireRole('super_admin'), async (c) => {
  const body = await parseJsonBody(c);
  const providerService = new EmailProviderService(c.env.DB);

  // Basic validation - should use Zod
  if (!body.name || !body.provider || !body.type || !body.config || !body.fromEmail) {
    return c.json({ success: false, error: 'Missing required fields' }, 400 as any);
  }

  const provider = await providerService.createProvider({ ...body, config: restoreMaskedSecrets(body.config) });
  return c.json({ success: true, data: emailProviderView(provider), message: 'Email provider created' });
});

app.put('/api/admin/email-providers/:id', adminAuthMiddleware, requireRole('super_admin'), async (c) => {
  const id = c.req.param('id');
  const body = await parseJsonBody(c);
  const providerService = new EmailProviderService(c.env.DB);

  const stored = await providerService.getProvider(id);
  if (!stored) throw new NotFoundError('Email provider not found');
  if (body.config) body.config = restoreMaskedSecrets(body.config, stored.config);

  const provider = await providerService.updateProvider(id, body);
  return c.json({ success: true, data: emailProviderView(provider), message: 'Email provider updated' });
});

app.delete('/api/admin/email-providers/:id', adminAuthMiddleware, requireRole('super_admin'), async (c) => {
  const id = c.req.param('id');
  const providerService = new EmailProviderService(c.env.DB);

  await providerService.deleteProvider(id);
  return c.json({ success: true, message: 'Email provider deleted' });
});

// ============================================================
// EMAIL TEMPLATE ROUTES
// ============================================================

app.get('/api/admin/email-templates', adminAuthMiddleware, requireRole('super_admin', 'admin'), async (c) => {
  const templateService = new EmailTemplateService(c.env.DB);
  const templates = await templateService.getSystemTemplates();
  return c.json({ success: true, data: templates });
});

app.get('/api/admin/projects/:projectId/email-templates', adminAuthMiddleware, requireRole('super_admin', 'admin'), async (c) => {
  const projectId = c.req.param('projectId');
  const templateService = new EmailTemplateService(c.env.DB);
  const templates = await templateService.getProjectTemplates(projectId);
  return c.json({ success: true, data: templates });
});

app.put('/api/admin/email-templates/:type', adminAuthMiddleware, requireRole('super_admin'), async (c) => {
  const type = c.req.param('type') as any;
  const body = await parseJsonBody<TemplateBody>(c);
  const templateService = new EmailTemplateService(c.env.DB);

  const template = await templateService.createOrUpdateTemplate(null, type, body);
  return c.json({ success: true, data: template, message: 'Template updated' });
});

app.put('/api/admin/projects/:projectId/email-templates/:type', adminAuthMiddleware, requireRole('super_admin'), async (c) => {
  const projectId = c.req.param('projectId');
  const type = c.req.param('type') as any;
  const body = await parseJsonBody<TemplateBody>(c);
  const templateService = new EmailTemplateService(c.env.DB);

  const template = await templateService.createOrUpdateTemplate(projectId, type, body);
  return c.json({ success: true, data: template, message: 'Template updated' });
});

// Send a template to the admin who asks, with made-up values
app.post('/api/admin/projects/:projectId/email-templates/:type/test', adminAuthMiddleware, requireRole('super_admin', 'admin'), async (c) => {
  const data = await sendTestEmail(c.env, c.get('admin'), c.req.param('projectId'), c.req.param('type'));
  return c.json({ success: true, data, message: `Test email sent to ${data.to}` });
});

app.delete('/api/admin/projects/:projectId/email-templates/:id', adminAuthMiddleware, requireRole('super_admin'), async (c) => {
  const id = c.req.param('id');
  const templateService = new EmailTemplateService(c.env.DB);

  await templateService.deleteProjectTemplate(c.req.param('projectId'), id);
  return c.json({ success: true, message: 'Template reset to system default' });
});

// ============================================================
// AUTH ROUTES (Per-Project)
// ============================================================

// Register
app.post('/api/auth/:projectId/register', async (c) => {
  const projectId = c.req.param('projectId');
  const body = await parseJsonBody(c);
  const data = validate(registerSchema, body);

  const result = await authService.register(c.env, projectId, data, c.req.raw);

  // Send email confirmation (non-blocking - don't fail registration if email fails)
  try {
    // Get project for name
    const project = await projectService.getProject(c.env, projectId);

    if (project) {
        // Create confirmation token
        const { token } = await emailConfirmationService.createConfirmationToken(
          c.env,
          projectId,
          result.user.id,
          result.user.email
        );

        // Generate confirmation URL - prioritize project.siteUrl over env variable
        const baseUrl = project.siteUrl || c.env.EMAIL_CONFIRMATION_BASE_URL;
        if (!baseUrl) {
          throw new Error('No siteUrl configured for project and no EMAIL_CONFIRMATION_BASE_URL env variable set');
        }
        const confirmationUrl = `${baseUrl}/confirm-email?token=${token}`;

        // Send confirmation email
        await emailService.sendConfirmationEmail(
          c.env,
          result.user.email,
          project.name,
          confirmationUrl,
          projectId
        );

        // Log which URL source is being used
        console.log('Email confirmation URL source:', project.siteUrl ? 'project.siteUrl' : 'EMAIL_CONFIRMATION_BASE_URL');
        console.log('Email confirmation sent to:', result.user.email);
      }
    } catch (emailError: any) {
      // Log error but don't block registration
      console.error('Failed to send confirmation email:', emailError.message);

      // Log audit event for email failure
      await auditService.logEvent(c.env, {
        projectId,
        eventType: 'email_confirmation_failed',
        eventStatus: 'warning',
        userId: result.user.id,
        eventData: {
          email: result.user.email,
          error: emailError.message
        },
      });
    }

  return c.json({
    success: true,
    data: {
      user: sessionUser(result.user),
      accessToken: result.accessToken,
      refreshToken: result.refreshToken,
    },
  });
});

// Login
app.post('/api/auth/:projectId/login', async (c) => {
  const projectId = c.req.param('projectId');
  const body = await parseJsonBody(c);
  const data = validate(loginSchema, body);

  const result = await authService.login(c.env, projectId, data, c.req.raw);

  return c.json({
    success: true,
    data: {
      user: sessionUser(result.user),
      accessToken: result.accessToken,
      refreshToken: result.refreshToken,
    },
  });
});

// Sign in with Google: exchange a Google ID token (web or iPhone) for a session.
app.post('/api/auth/:projectId/google', async (c) => {
  const projectId = c.req.param('projectId');
  const body = await parseJsonBody(c);
  const data = validate(googleSignInSchema, body);
  const ipAddress = getIpAddress(c.req.raw);

  // The provider sign-in routes are held to the same limit as the password ones.
  await rateLimitService.checkRateLimit(c.env, projectId, 'oauth', ipAddress);
  try {
    const result = await googleService.signIn(c.env, projectId, data, { deviceName: data.deviceName });
    await rateLimitService.recordAttempt(
      c.env, projectId, 'oauth', ipAddress, result.user.email, true, result.user.id
    );
    return c.json({
      success: true,
      data: {
        user: sessionUser(result.user),
        accessToken: result.accessToken,
        refreshToken: result.refreshToken,
      },
    });
  } catch (error) {
    await rateLimitService.recordAttempt(
      c.env, projectId, 'oauth', ipAddress, undefined, false, undefined,
      error instanceof Error ? error.message : 'Unknown error'
    );
    throw error;
  }
});

// Native Sign in with Apple: exchange Apple's identity token for a session.
app.post('/api/auth/:projectId/apple', async (c) => {
  const projectId = c.req.param('projectId');
  const body = await parseJsonBody(c);
  const data = validate(appleSignInSchema, body);
  const ipAddress = getIpAddress(c.req.raw);

  await rateLimitService.checkRateLimit(c.env, projectId, 'oauth', ipAddress);
  try {
    const result = await appleService.signIn(c.env, projectId, data, { deviceName: data.deviceName });
    await rateLimitService.recordAttempt(
      c.env, projectId, 'oauth', ipAddress, result.user.email, true, result.user.id
    );
    return c.json({
      success: true,
      data: {
        user: sessionUser(result.user),
        accessToken: result.accessToken,
        refreshToken: result.refreshToken,
        // True when this sign-in opened a new account; the app says so.
        accountCreated: result.accountCreated,
      },
    });
  } catch (error) {
    await rateLimitService.recordAttempt(
      c.env, projectId, 'oauth', ipAddress, undefined, false, undefined,
      error instanceof Error ? error.message : 'Unknown error'
    );
    throw error;
  }
});

// Get current user
app.get('/api/auth/:projectId/me', authMiddleware, async (c) => {
  const user = c.get('user');

  return c.json({
    success: true,
    data: {
      id: user.id,
      email: user.email,
      displayName: user.displayName,
      emailVerified: user.emailVerified,
      status: user.status,
      createdAt: user.createdAt,
    },
  });
});

// ============================================================
// ACCOUNT ROUTES (the member's own account)
// ============================================================

// The account, the ways in connected to it and the devices signed in to it.
app.get('/api/auth/:projectId/account', authMiddleware, async (c) => {
  const project = c.get('project');
  const user = c.get('user');
  const device = c.req.query('device');

  const summary = await accountService.summary(c.env, project, user, device);

  return c.json({ success: true, data: summary });
});

// Set a first password, or change the one there is. The other devices are signed out; this one stays.
app.post('/api/auth/:projectId/account/password', authMiddleware, async (c) => {
  const project = c.get('project');
  const user = c.get('user');
  const body = await parseJsonBody(c);
  const data = validate(setPasswordSchema, body);

  const result = await accountService.setPassword(c.env, project, user, data, {
    ipAddress: getIpAddress(c.req.raw),
    userAgent: getUserAgent(c.req.raw),
  });

  return c.json({
    success: true,
    data: {
      user: sessionUser(result.user),
    },
  });
});

// Ask for a new sign-in address. The name changes only when the link is used.
app.post('/api/auth/:projectId/account/email', authMiddleware, async (c) => {
  const project = c.get('project');
  const user = c.get('user');
  const body = await parseJsonBody(c);
  const data = validate(changeEmailSchema, body);

  const result = await accountService.requestEmailChange(c.env, project, user, data.newEmail);

  return c.json({
    success: true,
    data: { pendingEmail: result.pendingEmail },
    message: 'A confirmation link is on its way to the new address',
  });
});

// Apply the change the link carries. The link is clicked in a browser, so this route needs no access token.
app.get('/api/auth/:projectId/account/email/confirm', async (c) => {
  const projectId = c.req.param('projectId');
  const token = c.req.query('token');
  if (!token) throw new BadRequestError('Confirmation token required');

  const result = await accountService.confirmEmailChange(c.env, projectId, token);

  return c.json({
    success: true,
    data: { email: result.email },
    message: 'Your address has changed',
  });
});

// Connect an Apple ID to the account that is signed in. Its address may differ from the account's.
// Nothing is merged and nothing moves: an Apple ID that signs in to another account is refused.
app.post('/api/auth/:projectId/account/link/apple', authMiddleware, async (c) => {
  const project = c.get('project');
  const user = c.get('user');
  const body = await parseJsonBody(c);
  const data = validate(appleSignInSchema, body);
  const ipAddress = getIpAddress(c.req.raw);

  // The connecting routes are held to the same limit as the signing-in ones.
  await rateLimitService.checkRateLimit(c.env, project.id, 'oauth', ipAddress, user.email);
  try {
    await appleService.link(c.env, project, user, data);
  } catch (error) {
    await rateLimitService.recordAttempt(
      c.env, project.id, 'oauth', ipAddress, user.email, false, undefined,
      error instanceof Error ? error.message : 'Unknown error'
    );
    throw error;
  }
  await rateLimitService.recordAttempt(c.env, project.id, 'oauth', ipAddress, user.email, true, user.id);
  const summary = await accountService.summary(c.env, project, user, data.deviceName);

  return c.json({ success: true, data: summary });
});

// Connect a Google account to the account that is signed in, with the code of an authorization
// that was started with intent=link by this same account.
app.post('/api/auth/:projectId/account/link/google', authMiddleware, async (c) => {
  const project = c.get('project');
  const user = c.get('user');
  const body = await parseJsonBody(c);
  const data = validate(linkGoogleSchema, body);
  const ipAddress = getIpAddress(c.req.raw);

  await rateLimitService.checkRateLimit(c.env, project.id, 'oauth', ipAddress, user.email);
  try {
    const codeVerifier = await oauthService.consumeLinkAuthorization(
      c.env, project.id, 'google', data.redirect_uri, data.state, user.id
    );
    await oauthService.linkProvider(c.env, project, user, 'google', data.code, data.redirect_uri, codeVerifier);
  } catch (error) {
    await rateLimitService.recordAttempt(
      c.env, project.id, 'oauth', ipAddress, user.email, false, undefined,
      error instanceof Error ? error.message : 'Unknown error'
    );
    throw error;
  }
  await rateLimitService.recordAttempt(c.env, project.id, 'oauth', ipAddress, user.email, true, user.id);
  const summary = await accountService.summary(c.env, project, user);

  return c.json({ success: true, data: summary });
});

// Remove a way in from the account.
app.post('/api/auth/:projectId/account/provider/disconnect', authMiddleware, async (c) => {
  const project = c.get('project');
  const user = c.get('user');
  const body = await parseJsonBody(c);
  const data = validate(disconnectProviderSchema, body);

  const result = await accountService.disconnectProvider(c.env, project, user, data.provider);

  // The grant at Apple is told as it stands: only an answer from Apple ends it.
  const message = data.provider === 'apple'
    ? (result.appleGrant.status === 'ended'
      ? 'Apple is no longer connected to this account, and the grant at Apple has ended.'
      : 'Apple is no longer connected to this account. The grant at Apple ends when you remove the app in your Apple account settings.')
    : `${data.provider} is no longer connected to this account`;

  return c.json({
    success: true,
    data: { appleGrant: result.appleGrant },
    message,
  });
});

// End one session: one other device.
app.post('/api/auth/:projectId/account/sessions/:sessionId/end', authMiddleware, async (c) => {
  const project = c.get('project');
  const user = c.get('user');
  const sessionId = c.req.param('sessionId');

  const ended = await authService.revokeSession(c.env, project.id, user.id, sessionId);
  if (!ended) throw new BadRequestError('That device is not signed in to this account');

  return c.json({ success: true, message: 'That device is signed out' });
});

// End every session, including this one. The member signs in again.
app.post('/api/auth/:projectId/account/sessions/end-all', authMiddleware, async (c) => {
  const project = c.get('project');
  const user = c.get('user');

  await accountService.endAllSessions(c.env, project, user);

  return c.json({ success: true, message: 'Every device is signed out' });
});

// Send the confirmation message again. The address is used for nothing else.
app.post('/api/auth/:projectId/account/confirm-email', authMiddleware, async (c) => {
  const project = c.get('project');
  const user = c.get('user');

  await accountService.resendConfirmation(c.env, project, user);

  return c.json({ success: true, message: 'The confirmation message is on its way' });
});

// Delete the account: the sign-in identity, the sessions and the cloud copy go.
app.delete('/api/auth/:projectId/account', authMiddleware, async (c) => {
  const project = c.get('project');
  const user = c.get('user');
  const body = await parseJsonBody(c);
  const data = validate(deleteAccountSchema, body);

  await accountService.deleteAccount(c.env, project, user, data);

  return c.json({ success: true, message: 'The account is deleted' });
});


// ============================================================
// SERVICE ACCOUNT ROUTES
//
// The admin console acts on one member account through the API service. It holds a token of the
// project instead of the browser's session, so it never signs in as the member. The token belongs to
// the project in the path, so a token of another project never reaches these accounts.
// ============================================================

/**
 * The account the service acts on: the project of the path, and the account in it.
 *
 * A project that is not there, an account that is not there and an account that was deleted are the
 * same answer: there is nothing to act on.
 */
async function serviceAccount(env: Env, projectId: string, userId: string) {
  const project = await projectService.getProject(env, projectId);
  if (!project) {
    throw new NotFoundError('Project not found');
  }

  const user = await userService.getUserById(env, project.userTableName, userId);
  if (!user) {
    throw new NotFoundError('User not found');
  }

  return { project, user };
}

/**
 * The record of one service action: who acted, on which account of which project, and why.
 *
 * The token, the hash and the password never come near it.
 *
 * A record that cannot be written never changes the answer the caller gets: an action that happened
 * stays a success, and a refusal stays a refusal. The failure of the record is written down in the
 * log of the Worker.
 */
async function recordServiceAction(
  c: Context<{ Bindings: Env; Variables: Variables }>,
  input: {
    action: string;
    projectId: string;
    userId: string;
    reason?: string;
    eventStatus?: 'success' | 'failure';
    /** What else the row says about the action, such as where the account came from and went. */
    extra?: Record<string, unknown>;
  }
) {
  try {
    await auditService.logEvent(c.env, {
      projectId: input.projectId,
      eventType: 'admin_action',
      eventStatus: input.eventStatus ?? 'success',
      userId: input.userId,
      ipAddress: getIpAddress(c.req.raw),
      userAgent: getUserAgent(c.req.raw),
      eventData: {
        action: input.action,
        actor: 'service',
        projectId: input.projectId,
        ...(input.reason === undefined ? {} : { reason: input.reason }),
        ...(input.extra ?? {}),
      },
    });
  } catch (auditError) {
    // The record is wanted, but the answer the caller gets matters more.
    console.error('The service action could not be written down:', auditError);
  }
}

/**
 * One service action on one account.
 *
 * The action is recorded once, whether it went through or was refused: the row says who acted, on
 * which account of which project, and why. A refusal is a failure of the action, not an outage of the
 * service.
 */
async function withServiceRecord<T>(
  c: Context<{ Bindings: Env; Variables: Variables }>,
  input: { action: string; projectId: string; userId: string; reason?: string },
  work: () => Promise<T>
): Promise<T> {
  try {
    const result = await work();
    await recordServiceAction(c, { ...input, eventStatus: 'success' });
    return result;
  } catch (error) {
    await recordServiceAction(c, { ...input, eventStatus: 'failure' });
    throw error;
  }
}

// Suspend or restore one account of the project.
app.patch('/api/auth/:projectId/service/users/:userId/status', serviceAuthMiddleware, async (c) => {
  const projectId = c.req.param('projectId');
  const userId = c.req.param('userId');

  // The reason the console sent and where the account stood: both are written on the row of the
  // call, whether the call went through or was refused.
  let reason: string | undefined;
  let from: string | undefined;
  let to: string | undefined;

  try {
    const body = await parseJsonBody(c);
    // The console sends the reason as it is: an empty reason is a reason, and it is never a refusal.
    const data = validate(serviceUserStatusSchema, body);
    reason = data.reason;
    to = data.status;

    const { project, user } = await serviceAccount(c.env, projectId, userId);
    from = user.status;

    // The change writes no row of its own: the route writes the one row of this call, so that one
    // call never leaves two rows.
    const row = await changeUserStatus(
      c.env,
      projectId,
      project.userTableName,
      userId,
      { status: data.status, reason: data.reason },
      {
        actor: 'service',
        ipAddress: getIpAddress(c.req.raw),
        userAgent: getUserAgent(c.req.raw),
        callerWritesTheRecord: true,
      }
    );

    await recordServiceAction(c, {
      action: 'user_status_changed',
      projectId,
      userId,
      reason: data.reason,
      eventStatus: 'success',
      extra: { from, to },
    });

    return c.json({
      success: true,
      data: { userId: row.id, status: row.status, reason: data.reason },
    });
  } catch (error) {
    // The call was refused: the record says so, and says nothing about the token.
    await recordServiceAction(c, {
      action: 'user_status_changed',
      projectId,
      userId,
      reason,
      eventStatus: 'failure',
      extra: { from, to },
    });
    throw error;
  }
});

// End every session of one account of the project.
app.post('/api/auth/:projectId/service/users/:userId/sessions/end-all', serviceAuthMiddleware, async (c) => {
  const projectId = c.req.param('projectId');
  const userId = c.req.param('userId');

  const result = await withServiceRecord(
    c,
    { action: 'sessions_ended', projectId, userId },
    async () => {
      const { project, user } = await serviceAccount(c.env, projectId, userId);
      return accountService.endAllSessions(c.env, project, user, { actor: 'service' });
    }
  );

  return c.json({
    success: true,
    data: { userId, sessionsEnded: result.ended, notified: result.notified },
  });
});

// Send the confirmation message again, to one account of the project.
app.post('/api/auth/:projectId/service/users/:userId/resend-verification', serviceAuthMiddleware, async (c) => {
  const projectId = c.req.param('projectId');
  const userId = c.req.param('userId');

  const outcome = await withServiceRecord(
    c,
    { action: 'verification_resent', projectId, userId },
    async () => {
      const sent = await resendVerificationEmail(c.env, projectId, userId, {
        ipAddress: getIpAddress(c.req.raw),
        userAgent: getUserAgent(c.req.raw),
      });
      if (!sent.sent) {
        // The address is confirmed already: there is nothing to confirm again.
        throw new BadRequestError('Email is already verified');
      }
      return sent;
    }
  );

  return c.json({
    success: true,
    data: { userId: outcome.userId, sent: true },
  });
});

// Delete one account of the project: the account and its records go, and the record that it existed
// stays without the name, the address and the connected identity.
app.delete('/api/auth/:projectId/service/users/:userId', serviceAuthMiddleware, async (c) => {
  const projectId = c.req.param('projectId');
  const userId = c.req.param('userId');

  await withServiceRecord(c, { action: 'account_deleted', projectId, userId }, async () => {
    const { project, user } = await serviceAccount(c.env, projectId, userId);
    // The account is told before its rows go, and the identity goes with them.
    await accountService.removeAccount(c.env, project, user, 'service');
  });

  return c.json({
    success: true,
    data: { userId, deleted: true },
  });
});

// Refresh token
app.post('/api/auth/:projectId/refresh', async (c) => {  const projectId = c.req.param('projectId');
  const body = await parseJsonBody(c);

  const result = await authService.refreshToken(c.env, projectId, body.refreshToken);

  return c.json({
    success: true,
    data: {
      accessToken: result.accessToken,
      refreshToken: result.refreshToken,
    },
  });
});

// Logout
app.post('/api/auth/:projectId/logout', async (c) => {
  const body = await parseJsonBody(c);

  await authService.logout(c.env, body.refreshToken);

  return c.json({
    success: true,
    message: 'Logged out successfully',
  });
});

// Forgot password
app.post('/api/auth/:projectId/forgot-password', async (c) => {
  const projectId = c.req.param('projectId');
  const body = await parseJsonBody(c);
  const data = validate(forgotPasswordSchema, body);

  const ipAddress = getIpAddress(c.req.raw);
  const userAgent = getUserAgent(c.req.raw);

  try {
    // Check rate limiting for password reset requests
    await rateLimitService.checkRateLimit(c.env, projectId, 'password_reset', ipAddress, data.email);

    // Get project
    const project = await projectService.getProject(c.env, projectId);
    if (!project) {
      // Don't reveal if project exists for security
      return c.json({
        success: true,
        message: 'If an account exists with this email, a password reset link has been sent',
      });
    }

    // Look up user by email
    const user = await userService.getUserByEmail(c.env, project.userTableName, data.email);

    if (user) {
      // Create reset token
      const { token } = await passwordResetService.createResetToken(
        c.env,
        projectId,
        user.id,
        user.email
      );

      // Generate reset URL - prioritize project.siteUrl over env variable
      const baseUrl = project.siteUrl || c.env.PASSWORD_RESET_BASE_URL;
      if (!baseUrl) {
        throw new Error('No siteUrl configured for project and no PASSWORD_RESET_BASE_URL env variable set');
      }
      const resetUrl = `${baseUrl}/reset-password?token=${token}`;

      // Send password reset email
      await emailService.sendPasswordResetEmail(c.env, user.email, resetUrl, project.name, projectId);

      // Log which URL source is being used
      console.log('Password reset URL source:', project.siteUrl ? 'project.siteUrl' : 'PASSWORD_RESET_BASE_URL');

      // Log audit event
      await auditService.logEvent(c.env, {
        projectId,
        eventType: 'password_reset_requested',
        eventStatus: 'success',
        userId: user.id,
        ipAddress,
        userAgent,
        eventData: { email: user.email },
      });
    }

    // Record the attempt
    await rateLimitService.recordAttempt(
      c.env,
      projectId,
      'password_reset',
      ipAddress,
      data.email,
      true,
      user?.id
    );

    // Always return success to prevent email enumeration
    return c.json({
      success: true,
      message: 'If an account exists with this email, a password reset link has been sent',
    });
  } catch (error: any) {
    // Log audit event for failure
    await auditService.logEvent(c.env, {
      projectId,
      eventType: 'password_reset_requested',
      eventStatus: 'failure',
      ipAddress,
      userAgent,
      eventData: { email: data.email, error: error.message },
    });

    throw error;
  }
});

// Reset password
app.post('/api/auth/:projectId/reset-password', async (c) => {
  const projectId = c.req.param('projectId');
  const body = await parseJsonBody(c);
  const data = validate(resetPasswordSchema, body);

  const ipAddress = getIpAddress(c.req.raw);
  const userAgent = getUserAgent(c.req.raw);

  try {
    // Reset password using the token
    await passwordResetService.resetPassword(
      c.env,
      projectId,
      data.token,
      data.newPassword
    );

    // The service records the successful reset with the user; only failures are recorded here.
    return c.json({
      success: true,
      message: 'Password has been reset successfully',
    });
  } catch (error: any) {
    // Log audit event for failure
    await auditService.logEvent(c.env, {
      projectId,
      eventType: 'password_reset_completed',
      eventStatus: 'failure',
      ipAddress,
      userAgent,
      eventData: { error: error.message },
    });

    throw error;
  }
});

// Confirm email
app.get('/api/auth/:projectId/confirm-email', async (c) => {
  const projectId = c.req.param('projectId');
  const token = c.req.query('token');

  if (!token) {
    return c.json({
      success: false,
      error: 'Confirmation token required'
    }, 400);
  }

  const ipAddress = getIpAddress(c.req.raw);
  const userAgent = getUserAgent(c.req.raw);

  try {
    // Confirm email using the token
    const { userId, email } = await emailConfirmationService.confirmEmail(
      c.env,
      projectId,
      token
    );

    // Get project for welcome email
    const project = await projectService.getProject(c.env, projectId);

    if (project) {
      try {
        await emailService.sendWelcomeEmail(
          c.env,
          email,
          project.name,
          undefined,
          projectId
        );

        console.log('Welcome email sent to:', email);
      } catch (emailError: any) {
        console.error('Failed to send welcome email:', emailError.message);
      }
    }

    // Log audit event
    await auditService.logEvent(c.env, {
      projectId,
      eventType: 'email_confirmed',
      eventStatus: 'success',
      userId,
      ipAddress,
      userAgent,
      eventData: { email },
    });

    return c.json({
      success: true,
      message: 'Email confirmed successfully',
      data: { email },
    });
  } catch (error: any) {
    // Log audit event for failure
    await auditService.logEvent(c.env, {
      projectId,
      eventType: 'email_confirmed',
      eventStatus: 'failure',
      ipAddress,
      userAgent,
      eventData: { error: error.message },
    });

    throw error;
  }
});

// ============================================================
// OAUTH ROUTES
// ============================================================

// Get OAuth authorization URL
app.get('/api/auth/:projectId/oauth/:provider', async (c) => {
  const projectId = c.req.param('projectId');
  const provider = c.req.param('provider');
  const redirectUri = c.req.query('redirect_uri') || '';
  const intent = c.req.query('intent');
  if (intent !== undefined && intent !== 'sign_in' && intent !== 'link') throw new BadRequestError('Unknown intent');
  // A link state is bound to the account that is signed in, so it needs the access token.
  let linkUserId: string | undefined;
  let linkUserEmail: string | undefined;
  if (intent === 'link') {
    if (provider !== 'google') throw new BadRequestError('Only Google can be connected this way');
    await authMiddleware(c, async () => {});
    linkUserId = c.get('user').id;
    linkUserEmail = c.get('user').email;
    // Starting a connection is held to the same limit as signing in.
    await rateLimitService.checkRateLimit(c.env, projectId, 'oauth', getIpAddress(c.req.raw), linkUserEmail);
  }
  let browserSession = cookieValue(c.req.raw, 'oauth_session');
  if (!browserSession) {
    browserSession = crypto.randomUUID();
    c.header('Set-Cookie', `oauth_session=${encodeURIComponent(browserSession)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=600`);
  }
  let result;
  try {
    result = await oauthService.startAuthorization(c.env, projectId, provider, redirectUri, browserSession, linkUserId);
  } catch (error) {
    if (intent === 'link') {
      await rateLimitService.recordAttempt(
        c.env, projectId, 'oauth', getIpAddress(c.req.raw), linkUserEmail, false, undefined,
        error instanceof Error ? error.message : 'Unknown error'
      );
    }
    throw error;
  }
  return c.json({ success: true, data: result });
});

// OAuth callback
app.get('/api/auth/:projectId/oauth/:provider/callback', async (c) => {
  const projectId = c.req.param('projectId');
  const provider = c.req.param('provider');
  const code = c.req.query('code');
  const state = c.req.query('state');
  const redirectUri = c.req.query('redirect_uri') || '';
  const browserSession = cookieValue(c.req.raw, 'oauth_session');
  if (!code || !state || !browserSession) return c.json({ success: false, error: 'Authorization code, state, and browser session are required' }, 400);
  const codeVerifier = await oauthService.consumeAuthorization(c.env, projectId, provider, redirectUri, state, browserSession);
  const result = await oauthService.handleCallback(c.env, projectId, provider, code, redirectUri, codeVerifier, c.req.query('device_name') || undefined);
  c.header('Set-Cookie', 'oauth_session=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0');
  return c.json({
    success: true,
    data: {
      user: sessionUser(result.user),
      accessToken: result.accessToken,
      refreshToken: result.refreshToken,
      // The app says so when the sign-in opened a new account.
      accountCreated: result.accountCreated,
    },
  });
});

// ============================================================
// EXPORT
// ============================================================

export default app;
export { ProjectMail } from './project-mail';

export { CareSessions } from './care-sessions';
