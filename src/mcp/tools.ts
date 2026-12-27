import { z } from 'zod';
import {
  changeEmailSchema,
  createOAuthProviderSchema,
  createProjectSchema,
  deleteAccountSchema,
  disconnectProviderSchema,
  forgotPasswordSchema,
  getImportPreviewSchema,
  importFromSupabaseSchema,
  loginSchema,
  refreshTokenSchema,
  registerSchema,
  resetPasswordSchema,
  setPasswordSchema,
  updateOAuthProviderSchema,
  updateProjectSchema,
  validateSupabaseCredentialsSchema,
} from '../utils/validation';

/**
 * What agents can do with this service: one entry for each route.
 *
 * A tool is a name, a description and the shape of its arguments. What it does, and who may do it, is
 * the business of the route it calls. A route that gets no tool is written down in ROUTES_WITHOUT_TOOL
 * with the reason. test/mcp/coverage.test.ts fails while a route is in neither list.
 */
export interface RouteTool {
  name: string;
  title: string;
  description: string;
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  /**
   * The route. Each `:parameter` is an argument of the same name. The other arguments go in the query of
   * a GET and in the JSON body of everything else. `accessToken` goes in the Authorization header.
   */
  path: string;
  input: z.ZodObject<any>;
  /** A GET that changes something, such as following the link of a confirmation email. */
  writes?: boolean;
  /** Removes or overwrites something that is hard to bring back. Every DELETE does. */
  destructive?: boolean;
  /** The argument that is the whole body, when the body is not made of the arguments. */
  bodyFrom?: string;
}

export interface RouteWithoutTool {
  method: RouteTool['method'];
  path: string;
  reason: string;
  /** How the code of an app uses the route, when it is one that apps call. Shown in the integration guide. */
  forApps?: { purpose: string; credential: string };
}

const projectId = z.string().min(1).describe('The id of the project, as in list_projects');
const userId = z.string().min(1).describe('The id of the user inside the project');
const accessToken = z.string().min(1).describe('The access token of the member, from member_login or member_register');
const sessionId = z.string().min(1).describe('The id of the session, as in member_account');

const templateType = z.enum([
  'welcome', 'confirmation', 'password_reset', 'magic_link', 'email_change', 'otp', 'invite',
  'followup_member', 'followup_other',
  'email_changed', 'address_changed', 'password_changed', 'sessions_ended', 'account_deleted',
]);
const template = {
  subject: z.string().min(1),
  bodyHtml: z.string().min(1).describe('The HTML of the email. Unsafe tags are removed'),
  bodyText: z.string().optional(),
};

const emailProvider = {
  name: z.string().min(1),
  provider: z.enum([
    'sendgrid', 'postmark', 'mailgun', 'brevo', 'mailersend', 'mailchimp', 'mailjet', 'smtp2go', 'mailtrap',
    'resend', 'smtp', 'cloudflare', 'cloudflare_binding', 'custom',
  ]),
  type: z.enum(['api', 'smtp']),
  config: z.record(z.string(), z.any()).describe('The settings of the provider, such as apiKey'),
  fromEmail: z.string().email(),
  fromName: z.string().optional(),
  isDefault: z.boolean().optional(),
  isFallback: z.boolean().optional(),
};

const userFields = {
  email: z.string().email(),
  password: registerSchema.in.shape.password,
  displayName: z.string().min(1).max(100),
};

const ASK_FIRST = 'Ask the person you work for before you call it.';

export const ROUTE_TOOLS: RouteTool[] = [
  // The token
  {
    name: 'whoami',
    title: 'Who am I',
    description: 'The admin behind this token, with the scope, the project and the expiry of the token. Call it first.',
    method: 'GET',
    path: '/api/admin/whoami',
    input: z.strictObject({}),
  },
  {
    name: 'list_api_tokens',
    title: 'List API tokens',
    description: 'The API tokens of this admin, or of every admin for a super admin. Token values are never shown.',
    method: 'GET',
    path: '/api/admin/tokens',
    input: z.strictObject({}),
  },

  // Projects
  {
    name: 'list_projects',
    title: 'List projects',
    description: 'The projects of the service. Each app that uses the service is one project with its own users.',
    method: 'GET',
    path: '/api/admin/projects',
    input: z.strictObject({
      search: z.string().optional(),
      environment: z.enum(['development', 'staging', 'production']).optional(),
      enabled: z.boolean().optional(),
    }),
  },
  {
    name: 'get_project',
    title: 'Get a project',
    description: 'One project with its settings. To connect an app to it, get_integration_guide says more.',
    method: 'GET',
    path: '/api/admin/projects/:projectId',
    input: z.strictObject({ projectId }),
  },
  {
    name: 'create_project',
    title: 'Create a project',
    description:
      'Add an app to the service, with a user table of its own. siteUrl is where the links in emails lead, and ' +
      'redirectUrls are the only addresses a provider sign-in may return to. webOrigins are the web addresses ' +
      'whose pages may call the sign-in routes. Needs a super admin.',
    method: 'POST',
    path: '/api/admin/projects',
    input: z.strictObject(createProjectSchema.shape),
  },
  {
    name: 'update_project',
    title: 'Update a project',
    description: 'Change the settings that are given and leave the others. redirectUrls and webOrigins replace the whole list.',
    method: 'PUT',
    path: '/api/admin/projects/:projectId',
    input: z.strictObject({ projectId, ...updateProjectSchema.shape }),
  },
  {
    name: 'delete_project',
    title: 'Delete a project',
    description: `Delete a project and every user in it. It cannot be undone. ${ASK_FIRST}`,
    method: 'DELETE',
    path: '/api/admin/projects/:projectId',
    input: z.strictObject({ projectId }),
  },

  // Sign-in providers
  {
    name: 'list_oauth_providers',
    title: 'List sign-in providers',
    description: 'The sign-in providers of a project, such as Google. Client secrets are never shown.',
    method: 'GET',
    path: '/api/admin/projects/:projectId/oauth',
    input: z.strictObject({ projectId }),
  },
  {
    name: 'set_oauth_provider',
    title: 'Set a sign-in provider',
    description:
      'Add a sign-in provider to a project, or replace its client. The person you work for creates the client at ' +
      'the provider and gives you its id and secret. Built-in endpoints and scopes are used when they are left ' +
      'out. Other Google client ids that may sign in, such as an iOS one, go in additionalConfig.audiences. ' +
      'Needs a super admin.',
    method: 'POST',
    path: '/api/admin/projects/:projectId/oauth',
    destructive: true,
    input: z.strictObject({ projectId, ...createOAuthProviderSchema.shape }),
  },
  {
    name: 'update_oauth_provider',
    title: 'Update a sign-in provider',
    description: 'Change a sign-in provider, or switch it on or off. What is left out stays. Needs a super admin.',
    method: 'PUT',
    path: '/api/admin/projects/:projectId/oauth/:providerId',
    destructive: true,
    input: z.strictObject({
      projectId,
      providerId: z.string().min(1).describe('The id of the provider, as in list_oauth_providers'),
      ...updateOAuthProviderSchema.shape,
    }),
  },
  {
    name: 'delete_oauth_provider',
    title: 'Delete a sign-in provider',
    description: `Remove a sign-in provider. People who only use it can no longer sign in. ${ASK_FIRST}`,
    method: 'DELETE',
    path: '/api/admin/projects/:projectId/oauth/:providerId',
    input: z.strictObject({ projectId, providerId: z.string().min(1) }),
  },

  // Users
  {
    name: 'list_users',
    title: 'List users',
    description: 'The users of a project, newest first. search looks in the address and the name.',
    method: 'GET',
    path: '/api/admin/projects/:projectId/users',
    input: z.strictObject({
      projectId,
      search: z.string().optional(),
      status: z.enum(['active', 'suspended']).optional(),
      limit: z.number().int().min(1).max(200).default(20),
      offset: z.number().int().min(0).default(0),
    }),
  },
  {
    name: 'get_user',
    title: 'Get a user',
    description: 'One user of a project, with the ways they can sign in.',
    method: 'GET',
    path: '/api/admin/projects/:projectId/users/:userId',
    input: z.strictObject({ projectId, userId }),
  },
  {
    name: 'create_user',
    title: 'Create a user',
    description:
      'Add a user without sending an email. Without a password the user chooses one through send_password_reset. ' +
      'To try the sign-up that people see, use member_register.',
    method: 'POST',
    path: '/api/admin/projects/:projectId/users',
    input: z.strictObject({
      projectId,
      email: userFields.email,
      password: userFields.password.optional(),
      displayName: userFields.displayName.optional(),
    }),
  },
  {
    name: 'update_user',
    title: 'Update a user',
    description: 'Change the fields that are given. To suspend or restore a user, use set_user_status.',
    method: 'PUT',
    path: '/api/admin/projects/:projectId/users/:userId',
    destructive: true,
    input: z.strictObject({
      projectId,
      userId,
      email: userFields.email.optional(),
      password: userFields.password.optional(),
      displayName: userFields.displayName.optional(),
      emailVerified: z.boolean().optional(),
    }),
  },
  {
    name: 'set_user_status',
    title: 'Suspend or restore a user',
    description: 'A suspended user cannot sign in. The reason goes in the audit log.',
    method: 'PATCH',
    path: '/api/admin/projects/:projectId/users/:userId/status',
    destructive: true,
    input: z.strictObject({
      projectId,
      userId,
      status: z.enum(['active', 'suspended']),
      reason: z.string().optional(),
    }),
  },
  {
    name: 'delete_user',
    title: 'Delete a user',
    description: `Mark a user as deleted, so that they can no longer sign in. ${ASK_FIRST}`,
    method: 'DELETE',
    path: '/api/admin/projects/:projectId/users/:userId',
    input: z.strictObject({ projectId, userId }),
  },
  {
    name: 'send_password_reset',
    title: 'Send a password reset',
    description: 'Send the user an email with a link to choose a new password.',
    method: 'POST',
    path: '/api/admin/projects/:projectId/users/:userId/reset-password',
    input: z.strictObject({ projectId, userId }),
  },
  {
    name: 'resend_verification',
    title: 'Send the confirmation email again',
    description: 'Send the user the email that confirms their address.',
    method: 'POST',
    path: '/api/admin/projects/:projectId/users/:userId/resend-verification',
    input: z.strictObject({ projectId, userId }),
  },

  // Import from Supabase
  {
    name: 'check_supabase_credentials',
    title: 'Check Supabase credentials',
    description: 'Try a Supabase URL and service key, and count the users there. Changes nothing.',
    method: 'POST',
    path: '/api/admin/projects/:projectId/import-supabase/validate',
    input: z.strictObject({ projectId, ...validateSupabaseCredentialsSchema.shape }),
  },
  {
    name: 'preview_supabase_import',
    title: 'Preview a Supabase import',
    description: 'Show a few of the users an import would bring. Changes nothing.',
    method: 'POST',
    path: '/api/admin/projects/:projectId/import-supabase/preview',
    input: z.strictObject({ projectId, ...getImportPreviewSchema.shape }),
  },
  {
    name: 'import_supabase_users',
    title: 'Import users from Supabase',
    description: `Copy the users of a Supabase project into this one. Preview it first. ${ASK_FIRST}`,
    method: 'POST',
    path: '/api/admin/projects/:projectId/import-supabase',
    destructive: true,
    input: z.strictObject({ projectId, ...importFromSupabaseSchema.shape }),
  },

  // Emails
  {
    name: 'list_email_templates',
    title: 'List the default email templates',
    description: 'The templates for projects without one of their own. They show the {{placeholders}} of each type.',
    method: 'GET',
    path: '/api/admin/email-templates',
    input: z.strictObject({}),
  },
  {
    name: 'set_email_template',
    title: 'Set a default email template',
    description: `Replace a template for every project without one of its own. ${ASK_FIRST}`,
    method: 'PUT',
    path: '/api/admin/email-templates/:type',
    destructive: true,
    input: z.strictObject({ type: templateType, ...template }),
  },
  {
    name: 'list_project_email_templates',
    title: 'List the email templates of a project',
    description: 'The templates a project has of its own. The types that are missing use the default.',
    method: 'GET',
    path: '/api/admin/projects/:projectId/email-templates',
    input: z.strictObject({ projectId }),
  },
  {
    name: 'set_project_email_template',
    title: 'Set an email template of a project',
    description: 'Replace one email of a project. Keep the {{placeholders}} of the template it replaces.',
    method: 'PUT',
    path: '/api/admin/projects/:projectId/email-templates/:type',
    destructive: true,
    input: z.strictObject({ projectId, type: templateType, ...template }),
  },
  {
    name: 'send_test_email',
    title: 'Send a test email',
    description:
      'Send one email of a project with made-up values, to see that emails go out. It goes to the admin behind ' +
      'this token and to nobody else.',
    method: 'POST',
    path: '/api/admin/projects/:projectId/email-templates/:type/test',
    input: z.strictObject({ projectId, type: templateType }),
  },
  {
    name: 'reset_project_email_template',
    title: 'Go back to the default email template',
    description: 'Remove a template of a project, so that the default is used again.',
    method: 'DELETE',
    path: '/api/admin/projects/:projectId/email-templates/:templateId',
    input: z.strictObject({
      projectId,
      templateId: z.string().min(1).describe('The id of the template, as in list_project_email_templates'),
    }),
  },
  {
    name: 'list_email_providers',
    title: 'List email providers',
    description: 'The services that send the emails of every project. Secret settings read ********.',
    method: 'GET',
    path: '/api/admin/email-providers',
    input: z.strictObject({}),
  },
  {
    name: 'create_email_provider',
    title: 'Create an email provider',
    description: 'Add a service that sends emails. The default one sends for every project. Needs a super admin.',
    method: 'POST',
    path: '/api/admin/email-providers',
    input: z.strictObject({ ...emailProvider, enabled: z.boolean().default(true) }),
  },
  {
    name: 'update_email_provider',
    title: 'Update an email provider',
    description:
      'Change an email provider. config is replaced as a whole: send ******** for a secret that stays as it is. ' +
      'Needs a super admin.',
    method: 'PUT',
    path: '/api/admin/email-providers/:emailProviderId',
    destructive: true,
    input: z.strictObject({
      emailProviderId: z.string().min(1),
      ...z.object({ ...emailProvider, enabled: z.boolean() }).partial().shape,
    }),
  },
  {
    name: 'delete_email_provider',
    title: 'Delete an email provider',
    description: `Remove a service that sends emails, for every project. ${ASK_FIRST}`,
    method: 'DELETE',
    path: '/api/admin/email-providers/:emailProviderId',
    input: z.strictObject({ emailProviderId: z.string().min(1) }),
  },

  // The service
  {
    name: 'get_settings',
    title: 'Get the settings',
    description: 'The settings of the whole service.',
    method: 'GET',
    path: '/api/admin/settings',
    input: z.strictObject({}),
  },
  {
    name: 'update_settings',
    title: 'Update the settings',
    description: `Change the settings that are given, for the whole service. Read them first. ${ASK_FIRST}`,
    method: 'PUT',
    path: '/api/admin/settings',
    destructive: true,
    bodyFrom: 'settings',
    input: z.strictObject({ settings: z.record(z.string(), z.any()) }),
  },
  {
    name: 'list_audit_logs',
    title: 'Read the audit log',
    description: 'What happened in the service, newest first. The place to look when a sign-in or an email fails.',
    method: 'GET',
    path: '/api/admin/audit-logs',
    input: z.strictObject({
      projectId: projectId.optional(),
      eventType: z.string().optional().describe('For example user_login, admin_action or email_confirmation_failed'),
      since: z.string().optional().describe('Only from this time on, such as 2026-01-31T12:00:00Z'),
      limit: z.number().int().min(1).max(200).default(50),
    }),
  },
  {
    name: 'list_tenants',
    title: 'List tenants',
    description: 'The customers of the service, with how many projects and admins each one has. Needs a super admin.',
    method: 'GET',
    path: '/api/admin/tenants',
    input: z.strictObject({}),
  },
  {
    name: 'list_admin_users',
    title: 'List admins',
    description: 'Who can manage the service, and with which role. Needs a super admin.',
    method: 'GET',
    path: '/api/admin/users',
    input: z.strictObject({}),
  },

  // The routes that apps call, to try them as a member of a project
  {
    name: 'member_register',
    title: 'Sign up as a member',
    description: 'Create an account the way the app does, and get its tokens. Sends the confirmation email.',
    method: 'POST',
    path: '/api/auth/:projectId/register',
    input: z.strictObject({ projectId, ...registerSchema.in.shape }),
  },
  {
    name: 'member_login',
    title: 'Sign in as a member',
    description: 'Sign in with an address and a password, and get an access token and a refresh token.',
    method: 'POST',
    path: '/api/auth/:projectId/login',
    input: z.strictObject({ projectId, ...loginSchema.shape }),
  },
  {
    name: 'member_refresh',
    title: 'Renew a session',
    description: 'Exchange a refresh token for new tokens. The old refresh token stops working.',
    method: 'POST',
    path: '/api/auth/:projectId/refresh',
    input: z.strictObject({ projectId, ...refreshTokenSchema.shape }),
  },
  {
    name: 'member_logout',
    title: 'Sign out',
    description: 'End the session of a refresh token.',
    method: 'POST',
    path: '/api/auth/:projectId/logout',
    input: z.strictObject({ projectId, ...refreshTokenSchema.shape }),
  },
  {
    name: 'member_me',
    title: 'Get the signed-in member',
    description: 'The member an access token belongs to. A backend can use it to check a token.',
    method: 'GET',
    path: '/api/auth/:projectId/me',
    input: z.strictObject({ projectId, accessToken }),
  },
  {
    name: 'member_forgot_password',
    title: 'Ask for a password reset',
    description: 'Send the reset email. The answer is the same when nobody has the address.',
    method: 'POST',
    path: '/api/auth/:projectId/forgot-password',
    input: z.strictObject({ projectId, ...forgotPasswordSchema.shape }),
  },
  {
    name: 'member_reset_password',
    title: 'Reset a password',
    description: 'Choose a new password with the token from the reset email.',
    method: 'POST',
    path: '/api/auth/:projectId/reset-password',
    destructive: true,
    input: z.strictObject({ projectId, ...resetPasswordSchema.shape }),
  },
  {
    name: 'member_confirm_email',
    title: 'Confirm an address',
    description: 'Confirm the address of a new account with the token from the confirmation email.',
    method: 'GET',
    path: '/api/auth/:projectId/confirm-email',
    writes: true,
    input: z.strictObject({ projectId, token: z.string().min(1) }),
  },
  {
    name: 'member_account',
    title: 'Get the account of a member',
    description: 'The account, the ways to sign in to it and the devices that are signed in.',
    method: 'GET',
    path: '/api/auth/:projectId/account',
    input: z.strictObject({ projectId, accessToken, device: z.string().optional() }),
  },
  {
    name: 'member_set_password',
    title: 'Set or change a password',
    description: 'Set a first password, or change it with currentPassword. Other devices are signed out.',
    method: 'POST',
    path: '/api/auth/:projectId/account/password',
    destructive: true,
    input: z.strictObject({ projectId, accessToken, ...setPasswordSchema.shape }),
  },
  {
    name: 'member_change_email',
    title: 'Ask for a new address',
    description: 'Send a link to the new address. The address changes when the link is used.',
    method: 'POST',
    path: '/api/auth/:projectId/account/email',
    input: z.strictObject({ projectId, accessToken, ...changeEmailSchema.shape }),
  },
  {
    name: 'member_confirm_email_change',
    title: 'Confirm a new address',
    description: 'Apply a change of address with the token from its email.',
    method: 'GET',
    path: '/api/auth/:projectId/account/email/confirm',
    writes: true,
    input: z.strictObject({ projectId, token: z.string().min(1) }),
  },
  {
    name: 'member_resend_confirmation',
    title: 'Ask for the confirmation email again',
    description: 'Send the signed-in member the email that confirms their address.',
    method: 'POST',
    path: '/api/auth/:projectId/account/confirm-email',
    input: z.strictObject({ projectId, accessToken }),
  },
  {
    name: 'member_disconnect_provider',
    title: 'Disconnect a provider',
    description: 'Remove Google or Apple from the account of the signed-in member.',
    method: 'POST',
    path: '/api/auth/:projectId/account/provider/disconnect',
    destructive: true,
    input: z.strictObject({ projectId, accessToken, ...disconnectProviderSchema.shape }),
  },
  {
    name: 'member_end_session',
    title: 'Sign out one device',
    description: 'End one session of the signed-in member.',
    method: 'POST',
    path: '/api/auth/:projectId/account/sessions/:sessionId/end',
    destructive: true,
    input: z.strictObject({ projectId, accessToken, sessionId }),
  },
  {
    name: 'member_end_all_sessions',
    title: 'Sign out every device',
    description: 'End every session of the signed-in member, this one included.',
    method: 'POST',
    path: '/api/auth/:projectId/account/sessions/end-all',
    destructive: true,
    input: z.strictObject({ projectId, accessToken }),
  },
  {
    name: 'member_delete_account',
    title: 'Delete the account of a member',
    description: `Delete the account of the signed-in member and its records. It cannot be undone. ${ASK_FIRST}`,
    method: 'DELETE',
    path: '/api/auth/:projectId/account',
    input: z.strictObject({ projectId, accessToken, ...deleteAccountSchema.shape }),
  },
];

const BROWSER_ONLY = 'Needs a signed-in browser by design, so that a leaked token cannot make itself permanent.';
const ADMIN_SIGN_IN = 'Signs an admin in to the admin manager, in a browser. The MCP has its own credential.';
const AT_THE_PROVIDER = 'Needs a person who signs in at the provider.';
const SERVICE_TOKEN = 'Takes the token that the backend of a project holds, and not the token of an admin.';

const NONE = 'none';
const MEMBER = 'access token of the member';
const SERVICE = 'service token of the project, kept on your backend';

export const ROUTES_WITHOUT_TOOL: RouteWithoutTool[] = [
  { method: 'GET', path: '/api/admin/login-options', reason: ADMIN_SIGN_IN },
  { method: 'GET', path: '/api/admin/google/start', reason: ADMIN_SIGN_IN },
  { method: 'GET', path: '/api/admin/google/callback', reason: ADMIN_SIGN_IN },
  { method: 'POST', path: '/api/admin/login', reason: ADMIN_SIGN_IN },
  { method: 'POST', path: '/api/admin/logout', reason: ADMIN_SIGN_IN },
  { method: 'POST', path: '/api/admin/bootstrap', reason: 'Creates the first admin, with a secret of the Worker.' },
  { method: 'POST', path: '/api/admin/bootstrap/complete', reason: 'Creates the first admin, with a secret of the Worker.' },
  { method: 'POST', path: '/api/admin/tokens', reason: BROWSER_ONLY },
  { method: 'DELETE', path: '/api/admin/tokens/:id', reason: BROWSER_ONLY },
  { method: 'DELETE', path: '/api/admin/tokens/current', reason: 'An agent would cut its own connection. Revoke tokens in the admin manager.' },
  { method: 'POST', path: '/api/admin/cli/approve', reason: BROWSER_ONLY },
  { method: 'POST', path: '/api/admin/cli/token', reason: 'Signs the CLI in. The MCP has its own credential.' },
  { method: 'POST', path: '/api/admin/projects/:id/jwt-secret/reveal', reason: BROWSER_ONLY },
  { method: 'POST', path: '/api/admin/tenants', reason: BROWSER_ONLY },
  { method: 'PUT', path: '/api/admin/tenants/:id', reason: BROWSER_ONLY },
  { method: 'POST', path: '/api/admin/users', reason: BROWSER_ONLY },
  { method: 'PUT', path: '/api/admin/users/:id', reason: BROWSER_ONLY },
  { method: 'POST', path: '/api/admin/users/:id/change-password', reason: BROWSER_ONLY },
  { method: 'DELETE', path: '/api/admin/users/:id', reason: BROWSER_ONLY },
  {
    method: 'GET',
    path: '/api/auth/:projectId/oauth/:provider',
    reason: AT_THE_PROVIDER,
    forApps: {
      purpose:
        'Start a sign-in with a provider, with ?redirect_uri=, one of the redirectUrls of the project. Then send the ' +
        'browser to data.authUrl. The answer sets the cookie oauth_session, and the second step needs it back. A ' +
        'browser keeps it only for an app on the same domain as this service. Any other web app calls both steps ' +
        'from its server and keeps the cookie for the browser. With intent=link and the access token of the member ' +
        'it connects Google to their account.',
      credential: NONE,
    },
  },
  {
    method: 'GET',
    path: '/api/auth/:projectId/oauth/:provider/callback',
    reason: AT_THE_PROVIDER,
    forApps: {
      purpose:
        'Finish a sign-in with a provider, with the cookie oauth_session of the first step and the code, the state ' +
        'and the same redirect_uri in the query. It answers with the user and the tokens.',
      credential: NONE,
    },
  },
  {
    method: 'POST',
    path: '/api/auth/:projectId/google',
    reason: AT_THE_PROVIDER,
    forApps: { purpose: 'Sign in with { idToken } that Google gave a web or mobile app.', credential: NONE },
  },
  {
    method: 'POST',
    path: '/api/auth/:projectId/apple',
    reason: AT_THE_PROVIDER,
    forApps: {
      purpose: 'Sign in with { identityToken, nonce } from Sign in with Apple. Send the raw nonce, not its hash.',
      credential: NONE,
    },
  },
  {
    method: 'POST',
    path: '/api/auth/:projectId/account/link/google',
    reason: AT_THE_PROVIDER,
    forApps: { purpose: 'Connect Google with { code, state, redirect_uri } of an intent=link start.', credential: MEMBER },
  },
  {
    method: 'POST',
    path: '/api/auth/:projectId/account/link/apple',
    reason: AT_THE_PROVIDER,
    forApps: { purpose: 'Connect an Apple ID with { identityToken, nonce }.', credential: MEMBER },
  },
  {
    method: 'PATCH',
    path: '/api/auth/:projectId/service/users/:userId/status',
    reason: `${SERVICE_TOKEN} set_user_status does the same for an agent.`,
    forApps: { purpose: 'Suspend or restore a user with { status, reason }, from your backend.', credential: SERVICE },
  },
  {
    method: 'POST',
    path: '/api/auth/:projectId/service/users/:userId/sessions/end-all',
    reason: SERVICE_TOKEN,
    forApps: { purpose: 'Sign a user out everywhere, from your backend.', credential: SERVICE },
  },
  {
    method: 'POST',
    path: '/api/auth/:projectId/service/users/:userId/resend-verification',
    reason: `${SERVICE_TOKEN} resend_verification does the same for an agent.`,
    forApps: { purpose: 'Send a user the confirmation email again, from your backend.', credential: SERVICE },
  },
  {
    method: 'DELETE',
    path: '/api/auth/:projectId/service/users/:userId',
    reason: SERVICE_TOKEN,
    forApps: { purpose: 'Delete a user and their records, from your backend.', credential: SERVICE },
  },
];

/** Whether calling the tool changes nothing. */
export function onlyReads(tool: RouteTool): boolean {
  return tool.method === 'GET' && !tool.writes;
}
