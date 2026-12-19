// API Documentation Data Structure
export interface APIEndpoint {
  method: 'GET' | 'POST' | 'PUT' | 'DELETE';
  path: string;
  title: string;
  description: string;
  category: string;
  authentication?: 'Admin Session' | 'JWT Bearer' | 'None';
  headers?: Record<string, string>;
  requestBody?: {
    type: string;
    example: any;
    schema: Record<string, any>;
  };
  responses: {
    status: number;
    description: string;
    example: any;
  }[];
}

export const apiEndpoints: APIEndpoint[] = [
  // Admin Authentication
  {
    method: 'GET',
    path: '/api/admin/login-options',
    title: 'Admin Login Options',
    description: 'Which ways to sign in to the admin manager are open',
    category: 'Admin Auth',
    authentication: 'None',
    responses: [
      { status: 200, description: 'The open ways to sign in', example: { success: true, data: { google: true, password: true } } },
    ],
  },
  {
    method: 'GET',
    path: '/api/admin/google/start',
    title: 'Admin Login with Google',
    description: 'Open this in a browser. It goes to Google and comes back with an admin session cookie. Only existing admins get in',
    category: 'Admin Auth',
    authentication: 'None',
    responses: [
      { status: 302, description: 'Redirect to Google', example: null },
    ],
  },
  {
    method: 'POST',
    path: '/api/admin/cli/approve',
    title: 'Approve the CLI',
    description: 'Let authctl in, from a signed-in browser. The answer is a one-time code that works for five minutes',
    category: 'Admin Auth',
    authentication: 'Admin Session',
    requestBody: {
      type: 'application/json',
      schema: {
        name: 'string (required)',
        scope: 'read | write (required)',
        projectId: 'string',
        expiresInDays: 'number, 1 to 365. Default 90',
        challenge: 'string (required). The SHA-256 of the verifier, as base64url',
      },
      example: { name: 'authctl on my-laptop', scope: 'write', expiresInDays: 90, challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM' },
    },
    responses: [
      { status: 201, description: 'Approved', example: { success: true, data: { code: 'one_time_code_here' } } },
    ],
  },
  {
    method: 'POST',
    path: '/api/admin/cli/token',
    title: 'Trade a CLI Code',
    description: 'authctl trades the code and its verifier for an API token. A code works once, and a wrong verifier ends it',
    category: 'Admin Auth',
    authentication: 'None',
    requestBody: {
      type: 'application/json',
      schema: { code: 'string (required)', verifier: 'string (required)' },
      example: { code: 'one_time_code_here', verifier: 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk' },
    },
    responses: [
      { status: 201, description: 'The token', example: { success: true, data: { name: 'authctl on my-laptop', scope: 'write', projectId: null, token: 'aat_your_api_token' } } },
      { status: 401, description: 'The code is wrong, used or too old', example: { success: false, error: 'The code is not valid or has expired. Sign in again.' } },
    ],
  },
  {
    method: 'POST',
    path: '/api/admin/login',
    title: 'Admin Login',
    description: 'Authenticate as an admin user and receive a session token',
    category: 'Admin Auth',
    authentication: 'None',
    requestBody: {
      type: 'application/json',
      schema: {
        email: 'string (required)',
        password: 'string (required)',
      },
      example: {
        email: 'admin@example.com',
        password: 'SecurePassword123!',
      },
    },
    responses: [
      {
        status: 200,
        description: 'Login successful',
        example: {
          success: true,
          data: {
            sessionToken: 'admin_session_token_here',
            admin: {
              id: 'admin-id',
              email: 'admin@example.com',
              displayName: 'Admin User',
              role: 'super_admin',
            },
          },
        },
      },
      {
        status: 401,
        description: 'Invalid credentials',
        example: {
          success: false,
          error: 'Invalid credentials',
          code: 'AUTH_ERROR',
        },
      },
    ],
  },
  {
    method: 'POST',
    path: '/api/admin/logout',
    title: 'Admin Logout',
    description: 'Invalidate the current admin session',
    category: 'Admin Auth',
    authentication: 'Admin Session',
    headers: {
      'Authorization': 'Bearer aat_your_api_token',
    },
    responses: [
      {
        status: 200,
        description: 'Logout successful',
        example: {
          success: true,
          message: 'Logged out successfully',
        },
      },
    ],
  },

  // Projects Management
  {
    method: 'GET',
    path: '/api/admin/projects',
    title: 'List Projects',
    description: 'Get list of all authentication projects',
    category: 'Projects',
    authentication: 'Admin Session',
    headers: {
      'Authorization': 'Bearer aat_your_api_token',
    },
    responses: [
      {
        status: 200,
        description: 'Projects list retrieved',
        example: {
          success: true,
          data: [
            {
              id: 'project-id',
              name: 'my-app',
              description: 'My Application',
              environment: 'production',
              enabled: true,
              userTableName: 'project_abc123_users',
              createdAt: '2025-11-03T00:00:00Z',
            },
          ],
          total: 1,
        },
      },
    ],
  },
  {
    method: 'POST',
    path: '/api/admin/projects',
    title: 'Create Project',
    description: 'Create a new authentication project',
    category: 'Projects',
    authentication: 'Admin Session',
    headers: {
      'Authorization': 'Bearer aat_your_api_token',
    },
    requestBody: {
      type: 'application/json',
      schema: {
        name: 'string (required) - lowercase, hyphens, underscores only',
        description: 'string (optional)',
        environment: 'string (optional) - development | staging | production',
        siteUrl: 'string (optional) - used in the links of emails',
        redirectUrls: 'string[] (optional) - where a provider sign-in may return to',
        webOrigins: 'string[] (optional) - web addresses whose pages may call /api/auth of this project, without a path',
      },
      example: {
        name: 'my-app',
        description: 'My Application',
        environment: 'production',
        siteUrl: 'https://myapp.com',
        redirectUrls: ['https://myapp.com/auth/callback'],
        webOrigins: ['https://myapp.com'],
      },
    },
    responses: [
      {
        status: 201,
        description: 'Project created successfully',
        example: {
          success: true,
          data: {
            id: 'project-id',
            name: 'my-app',
            userTableName: 'project_abc123_users',
          },
          message: 'Project created successfully',
        },
      },
    ],
  },
  {
    method: 'GET',
    path: '/api/admin/projects/:id',
    title: 'Get Project',
    description: 'Get details of a specific project. jwtSecret is left out for every role. super_admin and admin read it with POST /api/admin/projects/:id/jwt-secret/reveal',
    category: 'Projects',
    authentication: 'Admin Session',
    headers: {
      'Authorization': 'Bearer aat_your_api_token',
    },
    responses: [
      {
        status: 200,
        description: 'Project details',
        example: {
          success: true,
          data: {
            id: 'project-id',
            name: 'my-app',
            description: 'My Application',
            environment: 'production',
            enabled: true,
          },
        },
      },
    ],
  },
  {
    method: 'DELETE',
    path: '/api/admin/projects/:id',
    title: 'Delete Project',
    description: 'Delete a project and all associated data',
    category: 'Projects',
    authentication: 'Admin Session',
    headers: {
      'Authorization': 'Bearer aat_your_api_token',
    },
    responses: [
      {
        status: 200,
        description: 'Project deleted',
        example: {
          success: true,
          message: 'Project deleted successfully',
        },
      },
    ],
  },

  // User Authentication
  {
    method: 'POST',
    path: '/api/auth/:projectId/register',
    title: 'Register User',
    description: 'Register a new user in a project',
    category: 'User Auth',
    authentication: 'None',
    requestBody: {
      type: 'application/json',
      schema: {
        email: 'string (required)',
        password: 'string (required) - min 8 chars',
        firstName: 'string (optional)',
        lastName: 'string (optional)',
      },
      example: {
        email: 'user@example.com',
        password: 'UserPassword123!',
        firstName: 'John',
        lastName: 'Doe',
      },
    },
    responses: [
      {
        status: 201,
        description: 'User registered successfully',
        example: {
          success: true,
          data: {
            user: {
              id: 'user-id',
              email: 'user@example.com',
              displayName: 'John Doe',
            },
            accessToken: 'jwt_access_token',
            refreshToken: 'refresh_token',
          },
        },
      },
    ],
  },
  {
    method: 'POST',
    path: '/api/auth/:projectId/login',
    title: 'User Login',
    description: 'Authenticate a user and receive access tokens',
    category: 'User Auth',
    authentication: 'None',
    requestBody: {
      type: 'application/json',
      schema: {
        email: 'string (required)',
        password: 'string (required)',
      },
      example: {
        email: 'user@example.com',
        password: 'UserPassword123!',
      },
    },
    responses: [
      {
        status: 200,
        description: 'Login successful',
        example: {
          success: true,
          data: {
            user: {
              id: 'user-id',
              email: 'user@example.com',
              displayName: 'John Doe',
            },
            accessToken: 'jwt_access_token',
            refreshToken: 'refresh_token',
          },
        },
      },
    ],
  },
  {
    method: 'POST',
    path: '/api/auth/:projectId/apple',
    title: 'Sign In With Apple',
    description: 'Native Sign in with Apple. The client sends the identity token Apple signed and the raw nonce it made for this attempt. The service hashes the nonce (SHA-256, lowercase hex) and compares it with the nonce claim in the token; a token without that nonce, or with another one, is refused. A nonce may be used once, so a replayed identity token is refused. An Apple identity that is already linked signs straight in; an Apple address that matches an account joins that account, whatever else that account already has.',
    category: 'User Auth',
    authentication: 'None',
    requestBody: {
      type: 'application/json',
      schema: {
        identityToken: 'string (required, the identity token Apple signed)',
        nonce: 'string (required, 16-200 characters, the raw nonce of this attempt; its SHA-256 hash is the token\'s nonce claim)',
        authorizationCode: 'string (optional)',
        deviceName: 'string (optional, the device the session belongs to)',
        fullName: 'object (optional, { givenName, familyName }; Apple shares it only on the first sign-in)',
      },
      example: {
        identityToken: 'eyJhbGciOiJSUzI1NiIsImtpZCI6...',
        nonce: 'a-fresh-random-nonce-for-this-attempt',
        deviceName: "John's iPhone",
        fullName: { givenName: 'John', familyName: 'Doe' },
      },
    },
    responses: [
      {
        status: 200,
        description: 'Signed in. accountCreated is true when this sign-in opened the account.',
        example: {
          success: true,
          data: {
            user: {
              id: 'user-id',
              email: 'user@example.com',
              displayName: 'John Doe',
            },
            accessToken: 'jwt_access_token',
            refreshToken: 'refresh_token',
            accountCreated: true,
          },
        },
      },
      { status: 400, description: 'The body does not carry a usable nonce', example: { success: false, error: 'Validation failed: nonce: String must contain at least 16 character(s)', code: 'VALIDATION_ERROR', statusCode: 400 } },
      { status: 400, description: 'The project has no Apple audience configured', example: { success: false, error: 'Sign in with Apple is not configured for this project', code: 'BAD_REQUEST', statusCode: 400 } },
      { status: 401, description: 'The token does not match the nonce of this request', example: { success: false, error: 'Apple identity token does not match the nonce of this request', code: 'AUTH_ERROR', statusCode: 401 } },
      { status: 401, description: 'The token is malformed, signed by another party, for another app, expired, or has no subject', example: { success: false, error: 'Apple identity token is not signed by Apple', code: 'AUTH_ERROR', statusCode: 401 } },
      { status: 401, description: 'This sign-in request was already used', example: { success: false, error: 'This sign-in request has already been used. Try again.', code: 'AUTH_ERROR', statusCode: 401 } },
      { status: 401, description: 'Apple shared no verified address, so the member signs in with the password and connects Apple from the account screen', example: { success: false, error: 'Apple did not share a verified email address', code: 'AUTH_ERROR', statusCode: 401 } },
      { status: 401, description: 'The address belongs to an account that never confirmed it; nothing is linked and nothing is taken away', example: { success: false, error: 'This address is not confirmed yet. Sign in with your password, confirm your address, then connect Apple from your account screen.', code: 'AUTH_ERROR', statusCode: 401 } },
      { status: 401, description: 'The account is not active', example: { success: false, error: 'Account is not active', code: 'AUTH_ERROR', statusCode: 401 } },
      { status: 404, description: 'The project is not known', example: { success: false, error: 'Project not found', code: 'NOT_FOUND', statusCode: 404 } },
      { status: 409, description: 'The Apple account is already connected to another account', example: { success: false, error: 'This Apple account is already connected to another account', code: 'CONFLICT_ERROR', statusCode: 409 } },
      { status: 429, description: 'Too many attempts from this address', example: { success: false, error: 'Rate limit exceeded. Please try again later.', code: 'RATE_LIMIT_ERROR', statusCode: 429 } },
    ],
  },
  {
    method: 'POST',
    path: '/api/auth/:projectId/refresh',
    title: 'Refresh Access Token',
    description: 'Get a new access token and refresh token using an existing refresh token. The old refresh token will be revoked.',
    category: 'User Auth',
    authentication: 'None',
    requestBody: {
      type: 'application/json',
      schema: {
        refreshToken: 'string (required)',
      },
      example: {
        refreshToken: 'your_refresh_token_here',
      },
    },
    responses: [
      {
        status: 200,
        description: 'Token refreshed successfully',
        example: {
          success: true,
          data: {
            accessToken: 'new_jwt_access_token',
            refreshToken: 'new_refresh_token',
          },
        },
      },
      {
        status: 401,
        description: 'Invalid or expired refresh token',
        example: {
          success: false,
          error: 'Invalid refresh token',
          code: 'AUTH_ERROR',
        },
      },
    ],
  },
  {
    method: 'POST',
    path: '/api/auth/:projectId/logout',
    title: 'User Logout',
    description: 'Logout user and revoke refresh token',
    category: 'User Auth',
    authentication: 'None',
    requestBody: {
      type: 'application/json',
      schema: {
        refreshToken: 'string (required)',
      },
      example: {
        refreshToken: 'your_refresh_token_here',
      },
    },
    responses: [
      {
        status: 200,
        description: 'Logout successful',
        example: {
          success: true,
          message: 'Logged out successfully',
        },
      },
    ],
  },
  {
    method: 'GET',
    path: '/api/auth/:projectId/me',
    title: 'Get Current User',
    description: 'Get the authenticated user\'s information',
    category: 'User Auth',
    authentication: 'JWT Bearer',
    headers: {
      'Authorization': 'Bearer your_access_token',
    },
    responses: [
      {
        status: 200,
        description: 'User information',
        example: {
          success: true,
          data: {
            id: 'user-id',
            email: 'user@example.com',
            displayName: 'John Doe',
            emailVerified: true,
            status: 'active',
            createdAt: '2025-11-03T00:00:00Z',
          },
        },
      },
    ],
  },
  {
    method: 'GET',
    path: '/api/auth/:projectId/account',
    title: 'Get Account',
    description: 'The account, the ways in connected to it and the devices signed in to it',
    category: 'User Auth',
    authentication: 'JWT Bearer',
    headers: {
      'Authorization': 'Bearer your_access_token',
    },
    responses: [
      {
        status: 200,
        description: 'The account, its ways in and its devices',
        example: {
          success: true,
          data: {
            user: {
              id: 'user-id',
              email: 'user@example.com',
              emailVerified: true,
              displayName: 'John Doe',
              status: 'active',
              createdAt: '2025-11-03T00:00:00Z',
            },
            waysIn: [
              { type: 'password', connected: true },
              { type: 'google', connected: true, detail: 'user@example.com' },
              { type: 'apple', connected: true, detail: 'relay@privaterelay.appleid.com' },
            ],
            devices: [
              {
                id: 'session-id',
                deviceName: 'John\'s iPhone',
                userAgent: 'CalisthenicsCare/1.0',
                lastUsedAt: '2025-11-03T00:00:00Z',
                createdAt: '2025-11-01T00:00:00Z',
                current: true,
              },
            ],
            appleGrant: { status: 'none', endedAt: null },
          },
        },
      },
    ],
  },
  {
    method: 'POST',
    path: '/api/auth/:projectId/account/password',
    title: 'Set Or Change Password',
    description: 'Set a first password on an account that has none, or change the one there is. Every other session ends; the session the request came from stays signed in.',
    category: 'User Auth',
    authentication: 'JWT Bearer',
    headers: {
      'Authorization': 'Bearer your_access_token',
    },
    requestBody: {
      type: 'application/json',
      schema: {
        newPassword: 'string (required)',
        currentPassword: 'string (required when the account already has a password)',
        keepSessionToken: 'string (optional, the session that stays signed in)',
      },
      example: {
        newPassword: 'NewSecurePassword123!',
        currentPassword: 'OldSecurePassword123!',
        keepSessionToken: 'refresh-token',
      },
    },
    responses: [
      {
        status: 200,
        description: 'The password is set',
        example: {
          success: true,
          data: { user: { id: 'user-id', email: 'user@example.com', displayName: 'John Doe' } },
        },
      },
      { status: 401, description: 'The current password is missing or not correct', example: { success: false, error: 'Your current password is required to change it' } },
    ],
  },
  {
    method: 'POST',
    path: '/api/auth/:projectId/account/email',
    title: 'Request Email Change',
    description: 'Ask for a new sign-in address. A confirmation link goes to the new address and the old address is told. The sign-in name changes only when the link is used.',
    category: 'User Auth',
    authentication: 'JWT Bearer',
    headers: {
      'Authorization': 'Bearer your_access_token',
    },
    requestBody: {
      type: 'application/json',
      schema: { newEmail: 'string (required)' },
      example: { newEmail: 'new@example.com' },
    },
    responses: [
      {
        status: 200,
        description: 'The link is on its way',
        example: {
          success: true,
          data: { pendingEmail: 'new@example.com' },
          message: 'A confirmation link is on its way to the new address',
        },
      },
      { status: 409, description: 'That address is already used by another account', example: { success: false, error: 'That address is already used by another account' } },
    ],
  },
  {
    method: 'GET',
    path: '/api/auth/:projectId/account/email/confirm',
    title: 'Confirm Email Change',
    description: 'Apply the change the link carries. The history, the plan and the backup do not move.',
    category: 'User Auth',
    authentication: 'None',
    responses: [
      {
        status: 200,
        description: 'The address has changed',
        example: { success: true, data: { email: 'new@example.com' }, message: 'Your address has changed' },
      },
      { status: 401, description: 'The link is not valid, was already used or has expired', example: { success: false, error: 'This link is not valid' } },
    ],
  },
  {
    method: 'POST',
    path: '/api/auth/:projectId/account/provider/disconnect',
    title: 'Disconnect A Way In',
    description: 'Remove a provider identity from the account. Refused when the account would be left with no way in: the guard counts every way in that would remain, the password and the other providers alike. When Apple is disconnected, the grant at Apple is ended first, if Apple allows it; the answer tells the truth either way.',
    category: 'User Auth',
    authentication: 'JWT Bearer',
    headers: {
      'Authorization': 'Bearer your_access_token',
    },
    requestBody: {
      type: 'application/json',
      schema: { provider: 'google | apple (required)' },
      example: { provider: 'google' },
    },
    responses: [
      {
        status: 200,
        description: 'The way in is removed',
        example: {
          success: true,
          data: { appleGrant: { status: 'none', endedAt: null } },
          message: 'google is no longer connected to this account',
        },
      },
      {
        status: 200,
        description: 'Apple is disconnected and the grant at Apple ended',
        example: {
          success: true,
          data: { appleGrant: { status: 'ended', endedAt: '2026-11-18T12:00:00.000Z' } },
          message: 'Apple is no longer connected to this account, and the grant at Apple has ended.',
        },
      },
      {
        status: 200,
        description: 'Apple is disconnected and the grant at Apple is still open',
        example: {
          success: true,
          data: { appleGrant: { status: 'open', endedAt: null } },
          message: 'Apple is no longer connected to this account. The grant at Apple ends when you remove the app in your Apple account settings.',
        },
      },
      { status: 400, description: 'That way in is not connected, or the account would be left with no way in at all', example: { success: false, error: 'Set a password before you disconnect this, or you will not be able to sign in again' } },
    ],
  },
  {
    method: 'POST',
    path: '/api/auth/:projectId/account/sessions/:sessionId/end',
    title: 'End One Session',
    description: 'Sign one other device out',
    category: 'User Auth',
    authentication: 'JWT Bearer',
    headers: {
      'Authorization': 'Bearer your_access_token',
    },
    responses: [
      {
        status: 200,
        description: 'That device is signed out',
        example: { success: true, message: 'That device is signed out' },
      },
      { status: 400, description: 'That device is not signed in to this account', example: { success: false, error: 'That device is not signed in to this account' } },
    ],
  },
  {
    method: 'POST',
    path: '/api/auth/:projectId/account/sessions/end-all',
    title: 'End Every Session',
    description: 'Sign every device out, including this one. The member signs in again.',
    category: 'User Auth',
    authentication: 'JWT Bearer',
    headers: {
      'Authorization': 'Bearer your_access_token',
    },
    responses: [
      {
        status: 200,
        description: 'Every device is signed out',
        example: { success: true, message: 'Every device is signed out' },
      },
    ],
  },
  {
    method: 'POST',
    path: '/api/auth/:projectId/account/confirm-email',
    title: 'Resend The Confirmation',
    description: 'Send the address confirmation message again. The address is used for nothing else.',
    category: 'User Auth',
    authentication: 'JWT Bearer',
    headers: {
      'Authorization': 'Bearer your_access_token',
    },
    responses: [
      {
        status: 200,
        description: 'The message is on its way',
        example: { success: true, message: 'The confirmation message is on its way' },
      },
      { status: 400, description: 'This address is already confirmed', example: { success: false, error: 'This address is already confirmed' } },
    ],
  },
  {
    method: 'DELETE',
    path: '/api/auth/:projectId/account',
    title: 'Delete The Account',
    description: 'Delete the account: every session ends and the identity goes. A record that the account existed stays, without the name, the address, the password or the connected identity.',
    category: 'User Auth',
    authentication: 'JWT Bearer',
    headers: {
      'Authorization': 'Bearer your_access_token',
    },
    requestBody: {
      type: 'application/json',
      schema: { password: 'string (required when the account has a password)' },
      example: { password: 'SecurePassword123!' },
    },
    responses: [
      {
        status: 200,
        description: 'The account is deleted',
        example: { success: true, message: 'The account is deleted' },
      },
      { status: 401, description: 'The password is missing or not correct', example: { success: false, error: 'Your password is required to delete the account' } },
    ],
  },
  {
    method: 'POST',
    path: '/api/auth/:projectId/forgot-password',
    title: 'Forgot Password',
    description: 'Request a password reset email',
    category: 'User Auth',
    authentication: 'None',
    requestBody: {
      type: 'application/json',
      schema: {
        email: 'string (required)',
      },
      example: {
        email: 'user@example.com',
      },
    },
    responses: [
      {
        status: 200,
        description: 'Request processed (always returns success)',
        example: {
          success: true,
          message: 'If an account exists with this email, a password reset link has been sent',
        },
      },
    ],
  },
  {
    method: 'POST',
    path: '/api/auth/:projectId/reset-password',
    title: 'Reset Password',
    description: 'Reset user password with token from email',
    category: 'User Auth',
    authentication: 'None',
    requestBody: {
      type: 'application/json',
      schema: {
        token: 'string (required)',
        newPassword: 'string (required) - min 8 chars',
      },
      example: {
        token: 'reset_token_from_email',
        newPassword: 'NewPassword123!',
      },
    },
    responses: [
      {
        status: 200,
        description: 'Password reset successfully',
        example: {
          success: true,
          message: 'Password has been reset successfully',
        },
      },
    ],
  },
  {
    method: 'GET',
    path: '/api/auth/:projectId/confirm-email',
    title: 'Confirm Email',
    description: 'Confirm user email address with token',
    category: 'User Auth',
    authentication: 'None',
    requestBody: {
      type: 'query',
      schema: {
        token: 'string (required)',
      },
      example: {
        token: 'confirmation_token_from_email',
      },
    },
    responses: [
      {
        status: 200,
        description: 'Email confirmed successfully',
        example: {
          success: true,
          message: 'Email confirmed successfully',
          data: { email: 'user@example.com' },
        },
      },
    ],
  },

  // Admin Users Management
  {
    method: 'GET',
    path: '/api/admin/users',
    title: 'List Admin Users',
    description: 'Get list of all admin users',
    category: 'Admin Users',
    authentication: 'Admin Session',
    headers: {
      'Authorization': 'Bearer aat_your_api_token',
    },
    responses: [
      {
        status: 200,
        description: 'Admin users list',
        example: {
          success: true,
          data: [
            {
              id: 'admin-id',
              email: 'admin@example.com',
              displayName: 'Admin User',
              role: 'super_admin',
              enabled: true,
              createdAt: '2025-11-03T00:00:00Z',
            },
          ],
        },
      },
    ],
  },
  {
    method: 'POST',
    path: '/api/admin/users',
    title: 'Create Admin User',
    description: 'Create a new admin user',
    category: 'Admin Users',
    authentication: 'Admin Session',
    headers: {
      'Authorization': 'Bearer aat_your_api_token',
    },
    requestBody: {
      type: 'application/json',
      schema: {
        email: 'string (required)',
        password: 'string (required) - min 8 chars',
        displayName: 'string (required)',
        role: 'string (required) - super_admin | admin | viewer',
      },
      example: {
        email: 'newadmin@example.com',
        password: 'AdminPass123!',
        displayName: 'New Admin',
        role: 'admin',
      },
    },
    responses: [
      {
        status: 201,
        description: 'Admin user created',
        example: {
          success: true,
          data: {
            id: 'admin-id',
            email: 'newadmin@example.com',
            displayName: 'New Admin',
            role: 'admin',
          },
          message: 'Admin user created successfully',
        },
      },
    ],
  },

  // Project Users Management
  {
    method: 'GET',
    path: '/api/admin/projects/:projectId/users',
    title: 'List Project Users',
    description: 'Get list of users in a specific project',
    category: 'Project Users',
    authentication: 'Admin Session',
    headers: {
      'Authorization': 'Bearer aat_your_api_token',
    },
    responses: [
      {
        status: 200,
        description: 'Project users list',
        example: {
          success: true,
          data: [
            {
              id: 'user-id',
              email: 'user@example.com',
              displayName: 'John Doe',
              emailVerified: true,
              status: 'active',
              createdAt: '2025-11-03T00:00:00Z',
            },
          ],
          total: 1,
        },
      },
    ],
  },
  {
    method: 'POST',
    path: '/api/admin/projects/:projectId/users',
    title: 'Create Project User',
    description: 'Create a new user in a project',
    category: 'Project Users',
    authentication: 'Admin Session',
    headers: {
      'Authorization': 'Bearer aat_your_api_token',
    },
    requestBody: {
      type: 'application/json',
      schema: {
        email: 'string (required)',
        password: 'string (required)',
        firstName: 'string (optional)',
        lastName: 'string (optional)',
      },
      example: {
        email: 'user@example.com',
        password: 'UserPass123!',
        firstName: 'John',
        lastName: 'Doe',
      },
    },
    responses: [
      {
        status: 201,
        description: 'User created',
        example: {
          success: true,
          data: {
            id: 'user-id',
            email: 'user@example.com',
            displayName: 'John Doe',
          },
          message: 'User created successfully',
        },
      },
    ],
  },

  // OAuth
  {
    method: 'GET',
    path: '/api/auth/:projectId/oauth/:provider',
    title: 'Get OAuth Authorization URL',
    description: 'Start a sign-in with a provider. The answer sets the cookie oauth_session, and the callback needs it back. An app on another domain calls both from its server.',
    category: 'OAuth',
    authentication: 'None',
    responses: [
      {
        status: 200,
        description: 'OAuth URL generated',
        example: {
          success: true,
          data: {
            authUrl: 'https://oauth-provider.com/authorize?...',
            state: 'csrf_state_token',
          },
        },
      },
    ],
  },
  {
    method: 'GET',
    path: '/api/auth/:projectId/oauth/:provider/callback',
    title: 'OAuth Callback',
    description: 'Finish a sign-in with a provider: code, state and redirect_uri in the query, and the cookie oauth_session of the first step',
    category: 'OAuth',
    authentication: 'None',
    responses: [
      {
        status: 200,
        description: 'OAuth authentication successful',
        example: {
          success: true,
          data: {
            user: {
              id: 'user-id',
              email: 'user@example.com',
              displayName: 'John Doe',
            },
            accessToken: 'jwt_access_token',
            refreshToken: 'refresh_token',
          },
        },
      },
    ],
  },

  // Health Check
  {
    method: 'GET',
    path: '/health',
    title: 'Health Check',
    description: 'Check if the service is running',
    category: 'System',
    authentication: 'None',
    responses: [
      {
        status: 200,
        description: 'Service is healthy',
        example: {
          status: 'ok',
          service: 'auth',
          timestamp: '2025-11-03T12:00:00Z',
        },
      },
    ],
  },
];

// Generate Postman Collection
export function generatePostmanCollection(baseUrl: string = 'https://auth.example.com') {
  const collection = {
    info: {
      name: 'Auth Service API',
      description: 'Complete API collection for multi-project authentication service',
      schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json',
    },
    variable: [
      {
        key: 'baseUrl',
        value: baseUrl,
        type: 'string',
      },
      {
        key: 'adminSession',
        value: '',
        type: 'string',
      },
      {
        key: 'accessToken',
        value: '',
        type: 'string',
      },
      {
        key: 'projectId',
        value: 'your-project-id',
        type: 'string',
      },
    ],
    item: [] as any[],
  };

  // Group endpoints by category
  const categories = Array.from(new Set(apiEndpoints.map(e => e.category)));

  categories.forEach(category => {
    const categoryEndpoints = apiEndpoints.filter(e => e.category === category);

    collection.item.push({
      name: category,
      item: categoryEndpoints.map(endpoint => ({
        name: endpoint.title,
        request: {
          method: endpoint.method,
          header: [
            {
              key: 'Content-Type',
              value: 'application/json',
              type: 'text',
            },
            ...(endpoint.headers ? Object.entries(endpoint.headers).map(([key, value]) => ({
              key,
              value: value.includes('session') ? '{{adminSession}}' : value.includes('token') ? '{{accessToken}}' : value,
              type: 'text',
            })) : []),
          ],
          body: endpoint.requestBody ? {
            mode: 'raw',
            raw: JSON.stringify(endpoint.requestBody.example, null, 2),
            options: {
              raw: {
                language: 'json',
              },
            },
          } : undefined,
          url: {
            raw: `{{baseUrl}}${endpoint.path.replace(':projectId', '{{projectId}}')}`,
            host: ['{{baseUrl}}'],
            path: endpoint.path.split('/').filter(Boolean).map(p =>
              p.startsWith(':') ? `{{${p.slice(1)}}}` : p
            ),
          },
          description: endpoint.description,
        },
        response: endpoint.responses.map(resp => ({
          name: resp.description,
          originalRequest: {
            method: endpoint.method,
            header: [],
            url: {
              raw: `{{baseUrl}}${endpoint.path}`,
            },
          },
          status: resp.description,
          code: resp.status,
          _postman_previewlanguage: 'json',
          header: [
            {
              key: 'Content-Type',
              value: 'application/json',
            },
          ],
          cookie: [],
          body: JSON.stringify(resp.example, null, 2),
        })),
      })),
    });
  });

  return collection;
}