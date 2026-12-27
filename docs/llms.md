# Cloudflare Auth Service API

## Admin credentials

Every `/api/admin/*` route takes one of two credentials:

- **API token**, for scripts, the CLI and agents: `Authorization: Bearer aat_...`. Create one with
  `POST /api/admin/tokens` from a signed-in admin session, with a `name`, a `scope` (`read` or `write`), an optional
  `projectId` and an optional `expiresInDays` (90 by default, 365 at most). The value is shown once.
- **Browser session**, for the admin UI: the `admin_session` cookie from Google sign-in
  (`GET /api/admin/google/start`) or `POST /api/admin/login`. Every write also sends the value of the `admin_csrf`
  cookie in the `X-CSRF-Token` header.

A token never does more than the current role of its owner. A token with a `projectId` works on that project only, and
cannot delete it. These actions need a browser session: creating tokens, approving the CLI, revoking other tokens,
changing admins, and `POST /api/admin/projects/:id/jwt-secret/reveal` (`super_admin` and `admin`).

An admin of a tenant (`admin.tenant` in `whoami`) reaches the projects of that tenant only. Any other project answers
404, and the routes about the whole service answer 403.

Answers never carry secrets. Projects come without `jwtSecret`, OAuth providers answer `hasClientSecret`, and the
secret settings of an email provider read `********`. Sending `********` back in an update keeps the stored value.

| Route | Purpose |
| --- | --- |
| `GET /api/admin/login-options` | Which of Google and password login are open. Needs no credential |
| `GET /api/admin/whoami` | The admin and token behind the call |
| `GET /api/admin/tokens` | Your tokens, or all of them for a super admin |
| `POST /api/admin/tokens` | Create a token |
| `DELETE /api/admin/tokens/current` | End the token used for the call |
| `DELETE /api/admin/tokens/:id` | Browser session only. End another token |
| `POST /api/admin/cli/approve` | Browser session only. Approve a CLI sign-in and get a one-time code |
| `GET /api/admin/tenants` | The customers of the service, with their projects and admins counted. Super admin |
| `POST /api/admin/tenants` | Browser session only. Add a customer: `name`, and `maxProjects` (3 by default) |
| `PUT /api/admin/tenants/:id` | Browser session only. Change `name`, `maxProjects` or `enabled` |
| `POST /api/admin/cli/token` | No credential. Trade `code` and `verifier` for a token, within five minutes |

## MCP

Agents can use the service through MCP at `/mcp`, with the same API token. See [MCP.md](MCP.md).

## Endpoints

----------------------------------------
TITLE: Trigger Password Reset
DESCRIPTION: Step 1 of 2. Initiate a password reset flow by sending an email with a reset link.
```typescript
// POST /api/auth/:projectId/forgot-password
// Requires: Valid projectId
const response = await fetch('https://your-worker.com/api/auth/PROJECT_ID/forgot-password', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    email: 'user@example.com'
  })
});

// Always returns success: true to prevent email enumeration
const result = await response.json();
// result: { success: true, message: "If an account exists..." }
```
----------------------------------------

----------------------------------------
TITLE: Complete Password Reset
DESCRIPTION: Step 2 of 2. Use the token from the email to set a new password.
```typescript
// POST /api/auth/:projectId/reset-password
// Requires: Token from email link
const response = await fetch('https://your-worker.com/api/auth/PROJECT_ID/reset-password', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    token: "TOKEN_FROM_EMAIL_URL",
    newPassword: "NewSecurePassword123!"
  })
});

const result = await response.json();
if (result.success) {
  // Password changed. User must now login with new password.
}
```
----------------------------------------

----------------------------------------
TITLE: Retrieve Audit Logs
DESCRIPTION: Fetch audit logs via Admin API. Newest first. Filters by project, event type and time. To follow the log, ask again with the time of the last entry and skip the ids you have.
```typescript
// GET /api/admin/audit-logs
// Headers: { Authorization: 'Bearer aat_...' }
const params = new URLSearchParams({
  projectId: 'optional-project-id',
  eventType: 'user_login', // optional
  since: '2026-01-31T12:00:00Z', // optional, from this time on
  limit: '50'
});

const response = await fetch(`https://your-worker.com/api/admin/audit-logs?${params}`, {
  headers: { Authorization: `Bearer ${adminApiToken}` }
});

const { data } = await response.json();
/* Response shape:
data: [{
  id: string,
  projectId: string | null,
  eventType: string, // e.g., 'user_login', 'project_created'
  eventStatus: 'success' | 'failure' | 'warning',
  userId: string | null,
  adminUserId: string | null,
  ipAddress: string | null,
  userAgent: string | null,
  eventData: string | null, // JSON string
  createdAt: string
}]
*/
```
----------------------------------------

----------------------------------------
TITLE: Update User via Admin API
DESCRIPTION: Admin endpoint to update user details, verify email/phone, or ban users.
```typescript
// PUT /api/admin/projects/:projectId/users/:userId
// Headers: { Authorization: 'Bearer aat_...' }
const response = await fetch('https://your-worker.com/api/admin/projects/PROJECT_ID/users/USER_ID', {
  method: 'PUT',
  headers: {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${adminApiToken}`
  },
  body: JSON.stringify({
    displayName: 'New Name',
    email: 'new@example.com',
    emailVerified: true,
    phoneVerified: true,
    status: 'suspended', // 'active' | 'suspended' | 'deleted'
    metadata: JSON.stringify({ role: 'editor' })
  })
});

const { data: updatedUser } = await response.json();
```
----------------------------------------

----------------------------------------
TITLE: Configure Global Rate Limits
DESCRIPTION: Set default rate limits for all projects via System Settings.
```typescript
// PUT /api/admin/settings
// Headers: { Authorization: 'Bearer aat_...' }
// NOTE: This sets GLOBAL defaults. Per-endpoint configuration is [NOT EXPOSED VIA API].
const response = await fetch('https://your-worker.com/api/admin/settings', {
  method: 'PUT',
  headers: {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${adminApiToken}`
  },
  body: JSON.stringify({
    defaultRateLimitWindow: 60, // seconds
    defaultRateLimitMax: 5      // attempts per window
  })
});
```
----------------------------------------

----------------------------------------
TITLE: Configure OAuth Provider
DESCRIPTION: Enable an OAuth provider (Google, GitHub, Microsoft, Apple) for a specific project.
```typescript
// POST /api/admin/projects/:projectId/oauth
// Headers: { Authorization: 'Bearer aat_...' }
const response = await fetch('https://your-worker.com/api/admin/projects/PROJECT_ID/oauth', {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${adminApiToken}`
  },
  body: JSON.stringify({
    providerName: 'google', // google, github, microsoft, apple, custom
    clientId: 'YOUR_GOOGLE_CLIENT_ID',
    clientSecret: 'YOUR_GOOGLE_CLIENT_SECRET',
    scopes: ['email', 'profile'],
    enabled: true
  })
});
```
----------------------------------------

----------------------------------------
TITLE: Get OAuth Authorization URL
DESCRIPTION: Start a sign-in with a provider. Do it on the server of the app: the cookie of the answer belongs to the domain of the service, and a browser drops it for an app on another domain.
```typescript
// GET /api/auth/:projectId/oauth/:provider
// redirect_uri has to be one of the redirectUrls of the project, to the letter.
const params = new URLSearchParams({ redirect_uri: 'https://your-app.com/auth/callback' });

const response = await fetch(`https://your-worker.com/api/auth/PROJECT_ID/oauth/google?${params}`);
const { data } = await response.json();
// data: { authUrl, state }

// Keep both for this browser, in a cookie of the app that scripts cannot read. They work for ten minutes.
const browserSession = response.headers.getSetCookie().find(line => line.startsWith('oauth_session='))?.split(';')[0];
// Then redirect the browser to data.authUrl.
```
----------------------------------------

----------------------------------------
TITLE: Handle OAuth Callback
DESCRIPTION: Exchange the code of the provider for tokens. First check that the state in the address is the one you kept.
```typescript
// GET /api/auth/:projectId/oauth/:provider/callback
const params = new URLSearchParams({
  code: 'CODE_FROM_PROVIDER',
  state: 'STATE_FROM_STEP_1',
  redirect_uri: 'https://your-app.com/auth/callback' // The same as in step 1
});

const response = await fetch(`https://your-worker.com/api/auth/PROJECT_ID/oauth/google/callback?${params}`, {
  headers: { Cookie: browserSession } // oauth_session=... from step 1
});
const { data } = await response.json();

// data: { user: { id, email, ... }, accessToken: "...", refreshToken: "...", accountCreated: true }
```
----------------------------------------

----------------------------------------
TITLE: Sign In With Apple
DESCRIPTION: Native Sign in with Apple. Send the identity token Apple signed and the raw nonce you made for this attempt. The service hashes the nonce (SHA-256, lowercase hex) and compares it with the nonce claim of the token; a token without that nonce, or with another one, is refused, and a nonce may be used once, so a replayed token is refused. An Apple identity that is already linked signs straight in; an Apple address that matches an account joins that account, whatever else that account already has.
```typescript
// POST /api/auth/:projectId/apple
const response = await fetch('https://your-worker.com/api/auth/PROJECT_ID/apple', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    identityToken: 'THE_IDENTITY_TOKEN_APPLE_SIGNED',
    nonce: 'THE_RAW_NONCE_OF_THIS_ATTEMPT', // 16-200 characters
    deviceName: "John's iPhone", // optional
    fullName: { givenName: 'John', familyName: 'Doe' }, // optional, first sign-in only
  }),
});

const { data } = await response.json();
// data: {
//   user: { id, email, displayName },
//   accessToken: "...",
//   refreshToken: "...",
//   accountCreated: true // true when this sign-in opened the account
// }

// Errors: 400 the project has no Apple audience, or the body carries no usable nonce;
//         401 the token does not match the nonce, was already used, is malformed or expired,
//                Apple shared no verified address, or the account's address was never confirmed;
//         404 the project is not known; 409 the Apple account belongs to another account;
//         429 too many attempts.
```
----------------------------------------

----------------------------------------
TITLE: Configure Email Provider
DESCRIPTION: Configure SendGrid or other providers for sending system emails.
```typescript
// POST /api/admin/email-providers
// Headers: { Authorization: 'Bearer aat_...' }
const response = await fetch('https://your-worker.com/api/admin/email-providers', {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${adminApiToken}`
  },
  body: JSON.stringify({
    name: 'Primary SendGrid',
    provider: 'sendgrid', // sendgrid, mailgun, postmark, resend, smtp
    type: 'api',
    fromEmail: 'noreply@your-app.com',
    fromName: 'Auth Service',
    isDefault: true,
    config: {
      apiKey: 'SG.your_api_key_here'
    }
  })
});
```
----------------------------------------

----------------------------------------
TITLE: Customize Email Templates
DESCRIPTION: Update the HTML/Text content for system emails (confirmation, password reset, welcome).
```typescript
// PUT /api/admin/email-templates/:type
// Type: confirmation | password_reset | welcome
const response = await fetch('https://your-worker.com/api/admin/email-templates/confirmation', {
  method: 'PUT',
  headers: {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${adminApiToken}`
  },
  body: JSON.stringify({
    subject: 'Confirm your account for {{project_name}}',
    bodyHtml: '<h1>Welcome!</h1><p>Click here: <a href="{{confirmation_url}}">Confirm Email</a></p>',
    bodyText: 'Welcome! Confirm here: {{confirmation_url}}'
  })
});
```
----------------------------------------

----------------------------------------
TITLE: Send Yourself a Test Email
DESCRIPTION: Send one template of a project with made-up values. It always goes to the admin behind the token.
```typescript
// POST /api/admin/projects/:projectId/email-templates/:type/test
const response = await fetch('https://your-worker.com/api/admin/projects/PROJECT_ID/email-templates/welcome/test', {
  method: 'POST',
  headers: { Authorization: `Bearer ${adminApiToken}` }
});
// { success: true, data: { to: 'you@example.com', type: 'welcome' } }, or 502 with the reason
```
----------------------------------------

----------------------------------------
TITLE: Let a Web App Call the Service
DESCRIPTION: A browser may call /api/auth/:projectId only from an address the project knows. The list replaces the one before.
```typescript
// PUT /api/admin/projects/:projectId
await fetch('https://your-worker.com/api/admin/projects/PROJECT_ID', {
  method: 'PUT',
  headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminApiToken}` },
  body: JSON.stringify({ webOrigins: ['https://my.app', 'http://localhost:3000'] }) // no path, https or localhost
});
```
----------------------------------------

----------------------------------------
TITLE: RBAC - Decode JWT and Check Role
DESCRIPTION: Decode the JWT on the client to check authentication state.
```typescript
// NOTE: JWT does not include a role claim by default.
// Implement RBAC by storing roles in your app DB and looking them up by user.id,
// or by adding custom claims to the token generation logic if modifying the source.

function decodeToken(token: string) {
  try {
    const base64Url = token.split('.')[1];
    const base64 = base64Url.replace(/-/g, '+').replace(/_/g, '/');
    const jsonPayload = decodeURIComponent(
      atob(base64).split('').map(c => '%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2)).join('')
    );
    return JSON.parse(jsonPayload);
  } catch (e) {
    return null;
  }
}

// Usage
const token = "ey...";
const payload = decodeToken(token);

if (payload) {
  console.log("User ID:", payload.sub);
  console.log("Email:", payload.email);
  console.log("Project:", payload.projectId);
  console.log("Expires:", new Date(payload.exp * 1000));
}
```
----------------------------------------

----------------------------------------
TITLE: Architecture Reference
DESCRIPTION: High-level system architecture overview.
```typescript
/**
 * ARCHITECTURE: Cloudflare Auth Service
 *
 * Runtime: Cloudflare Workers (V8 isolates, ~0ms cold start, global edge PoPs)
 * Database: Cloudflare D1 (SQLite at edge, eventually consistent reads)
 *
 * Multi-project isolation:
 *   Each project gets a dedicated user table: users_{projectId}
 *   JWT secrets are per-project and auto-generated on project creation
 *
 * Token model:
 *   accessToken  — short-lived JWT (default: 1h), signed with project JWT secret
 *   refreshToken — long-lived opaque token stored in D1, rotated on use
 *                  A token that was just rotated works for 120 seconds more, so a lost answer
 *                  does not sign the user out. Ending a session ends that window too.
 *
 * Eventual consistency gotcha:
 *   D1 writes are not immediately visible on subsequent reads in the same request.
 *   Do not read-after-write within the same Worker invocation.
 *
 * Data residency:
 *   Free tier: Cloudflare selects D1 region automatically
 *   Paid tier: D1 supports location hints for regional data pinning
 *
 * Scaling: Workers scale horizontally by default. D1 scales to 10GB per database.
 *   For >10GB user data, partition by creating additional D1 databases per project group.
 */
```
----------------------------------------

----------------------------------------
TITLE: Read The Account
DESCRIPTION: The account, the ways in connected to it and the devices signed in to it. One person is one account, however they came in.
```typescript
// GET /api/auth/:projectId/account
// Requires: Bearer access token. The optional `device` query names the device the request came from.
const response = await fetch('https://your-worker.com/api/auth/PROJECT_ID/account?device=John%27s%20iPhone', {
  headers: { Authorization: 'Bearer ' + accessToken },
});

const result = await response.json();
// result: { success: true, data: {
//   user: { id, email, emailVerified, displayName, status, createdAt },
//   waysIn: [ { type: 'password', connected: true },
//              { type: 'google', connected: true, detail: 'user@example.com' },
//              { type: 'apple', connected: true, detail: 'relay@privaterelay.appleid.com' } ],
//   devices: [ { id, deviceName, userAgent, lastUsedAt, createdAt, current } ],
//   appleGrant: { status: 'none' | 'open' | 'ended' | 'not_configured', endedAt: null }
// } }
```
----------------------------------------

----------------------------------------
TITLE: Set A First Password
DESCRIPTION: Give a Google-only account a password, so the account has two ways in. Every other session ends; the session the request came from stays signed in.
```typescript
// POST /api/auth/:projectId/account/password
// Requires: Bearer access token
const response = await fetch('https://your-worker.com/api/auth/PROJECT_ID/account/password', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + accessToken },
  body: JSON.stringify({
    newPassword: 'NewSecurePassword123!',
    // currentPassword: required when the account already has one
    // keepSessionToken: the refresh token of the session that stays signed in
  }),
});

const result = await response.json();
// result: { success: true, data: { user: { id, email, displayName } } }
```
----------------------------------------

----------------------------------------
TITLE: Change The Email Address
DESCRIPTION: Step 1 of 2. Ask for a new sign-in address. The link goes to the new address and the old address is told. The sign-in name changes only when the link is used, and the history, the plan and the backup do not move.
```typescript
// POST /api/auth/:projectId/account/email
// Requires: Bearer access token
const response = await fetch('https://your-worker.com/api/auth/PROJECT_ID/account/email', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + accessToken },
  body: JSON.stringify({ newEmail: 'new@example.com' }),
});

const result = await response.json();
// result: { success: true, data: { pendingEmail: 'new@example.com' } }
```
----------------------------------------

----------------------------------------
TITLE: Confirm The Email Address
DESCRIPTION: Step 2 of 2. Use the token from the link to make the new address the sign-in name.
```typescript
// GET /api/auth/:projectId/account/email/confirm?token=TOKEN_FROM_EMAIL_URL
// Requires: nothing; the link is clicked in a browser
const response = await fetch(
  'https://your-worker.com/api/auth/PROJECT_ID/account/email/confirm?token=' + encodeURIComponent(token)
);

const result = await response.json();
// result: { success: true, data: { email: 'new@example.com' } }
```
----------------------------------------

----------------------------------------
TITLE: Disconnect A Way In
DESCRIPTION: Remove a provider identity from the account. Refused when the account would be left with no way in: the guard counts every way in that would remain, the password and the other providers alike. When Apple is disconnected, the grant at Apple is ended first, if Apple allows it; the answer tells the member the truth either way.
```typescript
// POST /api/auth/:projectId/account/provider/disconnect
// Requires: Bearer access token
const response = await fetch('https://your-worker.com/api/auth/PROJECT_ID/account/provider/disconnect', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + accessToken },
  body: JSON.stringify({ provider: 'google' }),
});

const result = await response.json();
// result: { success: true, data: { appleGrant: { status: 'none', endedAt: null } },
//           message: 'google is no longer connected to this account' }
//
// With provider: 'apple' the message is one of:
//   'Apple is no longer connected to this account, and the grant at Apple has ended.'
//   'Apple is no longer connected to this account. The grant at Apple ends when you remove the app in your Apple account settings.'
```
----------------------------------------

----------------------------------------
TITLE: End The Sessions
DESCRIPTION: Sign one other device out, or every device out including this one.
```typescript
// POST /api/auth/:projectId/account/sessions/{sessionId}/end   — one other device
// POST /api/auth/:projectId/account/sessions/end-all             — every device
// Requires: Bearer access token
const response = await fetch('https://your-worker.com/api/auth/PROJECT_ID/account/sessions/end-all', {
  method: 'POST',
  headers: { Authorization: 'Bearer ' + accessToken },
});

const result = await response.json();
// result: { success: true, message: 'Every device is signed out' }
```
----------------------------------------

----------------------------------------
TITLE: Delete The Account
DESCRIPTION: End every session and remove the identity. A record that the account existed stays, without the name, the address, the password or the connected identity.
```typescript
// DELETE /api/auth/:projectId/account
// Requires: Bearer access token, and the password when the account has one
const response = await fetch('https://your-worker.com/api/auth/PROJECT_ID/account', {
  method: 'DELETE',
  headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + accessToken },
  body: JSON.stringify({ password: 'SecurePassword123!' }),
});

const result = await response.json();
// result: { success: true, message: 'The account is deleted' }
```
----------------------------------------

<!-- markdownlint-configure-file {"MD013": false, "MD031": false} -->
