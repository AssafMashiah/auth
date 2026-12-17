import { drizzle } from 'drizzle-orm/d1';
import { eq, and } from 'drizzle-orm';
import { projectOAuthProviders } from '../db/schema';
import type { Env, OAuthProvider, CreateOAuthProviderData, Project, User } from '../types';
import { projectService } from './project-service';
import { userService } from './user-service';
import { providerIdentityService } from './provider-identity-service';
import { jwtService } from './jwt-service';
import { authService } from './auth-service';
import { AppError, NotFoundError, BadRequestError, AuthenticationError } from '../utils/errors';
import { accountService } from './account-service';
import { encrypt, decrypt } from '../utils/crypto';
import { createOAuthProviderSchema } from '../utils/validation';
import { generateOAuthState, generatePkcePair, isAllowedRedirectUri } from '../utils/oauth-security';

/**
 * OAuth Service - Handles OAuth provider configuration and flows
 */
export class OAuthService {
  /**
   * Configure an OAuth provider for a project
   * @param env - Environment bindings
   * @param data - OAuth provider data
   * @returns Created provider
   */
  async configureProvider(
    env: Env,
    data: CreateOAuthProviderData
  ): Promise<OAuthProvider> {
    // Validate at the service boundary too: the admin configure route is an upsert.
    // Empty endpoint strings and null are invalid; [] and {} explicitly clear
    // scopes and additional configuration. Undefined always means omitted.
    const parsed = createOAuthProviderSchema.safeParse(data);
    if (!parsed.success) throw new BadRequestError('Invalid OAuth provider configuration');
    data = { ...parsed.data, projectId: data.projectId };
    const db = drizzle(env.DB);

    // Verify project exists
    const project = await projectService.getProject(env, data.projectId);
    if (!project) {
      throw new NotFoundError('Project not found');
    }

    // Encrypt client secret if encryption key available
    let clientSecret = data.clientSecret;
    if (env.ENCRYPTION_KEY) {
      clientSecret = await encrypt(data.clientSecret, env.ENCRYPTION_KEY);
    }

    // Check if provider already exists
    const existing = await db
      .select()
      .from(projectOAuthProviders)
      .where(
        and(
          eq(projectOAuthProviders.projectId, data.projectId),
          eq(projectOAuthProviders.providerName, data.providerName)
        )
      )
      .get();

    // Omitted fields preserve stored configuration. Recover endpoints lost by
    // older credential updates using built-in defaults, without replacing any
    // non-empty custom endpoint (including tenant-specific Microsoft URLs).
    const endpoint = (incoming: string | undefined, stored: string | null | undefined, fallback: string) => {
      if (incoming !== undefined) return incoming;
      if (stored?.trim()) return stored;
      return fallback || null;
    };
    const configuration = {
      enabled: data.enabled ?? existing?.enabled ?? true,
      authorizationUrl: endpoint(data.authorizationUrl, existing?.authorizationUrl, this.getDefaultAuthUrl(data.providerName)),
      tokenUrl: endpoint(data.tokenUrl, existing?.tokenUrl, this.getDefaultTokenUrl(data.providerName)),
      userInfoUrl: endpoint(data.userInfoUrl, existing?.userInfoUrl, this.getDefaultUserInfoUrl(data.providerName)),
      scopes: data.scopes !== undefined ? JSON.stringify(data.scopes)
        : existing ? existing.scopes : JSON.stringify(this.getDefaultScopes(data.providerName)),
      additionalConfig: data.additionalConfig !== undefined ? JSON.stringify(data.additionalConfig)
        : existing?.additionalConfig ?? null,
    };

    if (existing) {
      // Update existing provider.
      // D1 does not reliably support Drizzle's .returning() clause, so we
      // run the UPDATE and then SELECT the row back by id.
      await db
        .update(projectOAuthProviders)
        .set({
          ...configuration,
          clientId: data.clientId,
          clientSecret,
        })
        .where(eq(projectOAuthProviders.id, existing.id));

      const updated = await db
        .select()
        .from(projectOAuthProviders)
        .where(eq(projectOAuthProviders.id, existing.id))
        .get();

      return updated as unknown as OAuthProvider;
    }

    // Create new provider.
    // D1 does not reliably support Drizzle's .returning() clause, so we run
    // the INSERT and then SELECT the row back by (projectId, providerName).
    await db
      .insert(projectOAuthProviders)
      .values({
        projectId: data.projectId,
        providerName: data.providerName,
        ...configuration,
        clientId: data.clientId,
        clientSecret,
      });

    const created = await db
      .select()
      .from(projectOAuthProviders)
      .where(
        and(
          eq(projectOAuthProviders.projectId, data.projectId),
          eq(projectOAuthProviders.providerName, data.providerName)
        )
      )
      .get();

    return created as unknown as OAuthProvider;
  }

  /**
   * Get OAuth authorization URL
   * @param env - Environment bindings
   * @param projectId - Project ID
   * @param providerName - Provider name
   * @param redirectUri - Redirect URI
   * @param state - State parameter for CSRF protection
   * @returns Authorization URL
   */
  async getAuthUrl(
    env: Env,
    projectId: string,
    providerName: string,
    redirectUri: string,
    state: string,
    codeChallenge?: string
  ): Promise<string> {
    const provider = await this.getProvider(env, projectId, providerName);
    if (!provider.enabled) {
      throw new BadRequestError('OAuth provider is disabled');
    }

    const scopes = provider.scopes ? JSON.parse(provider.scopes) : this.getDefaultScopes(providerName);
    const scopeString = Array.isArray(scopes) ? scopes.join(' ') : scopes;

    const params = new URLSearchParams({
      client_id: provider.clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: scopeString,
      state,
    });
    if (codeChallenge) {
      params.set('code_challenge', codeChallenge);
      params.set('code_challenge_method', 'S256');
    }

    return `${provider.authorizationUrl}?${params.toString()}`;
  }

  /**
   * Start an authorization and keep its state for ten minutes.
   *
   * A state is for a sign-in, unless `linkUserId` is given: then it is for connecting the provider
   * to that account, and only that account may finish it.
   */
  async startAuthorization(env: Env, projectId: string, providerName: string, redirectUri: string, browserSession: string, linkUserId?: string): Promise<{ authUrl: string; state: string }> {
    const project = await projectService.getProject(env, projectId);
    if (!project || !isAllowedRedirectUri(redirectUri, project.redirectUrls)) throw new BadRequestError('Redirect URI is not allowed');
    const state = generateOAuthState();
    const { codeVerifier, codeChallenge } = await generatePkcePair();
    const browserSessionHash = await this.hashBrowserSession(browserSession);
    await env.DB.prepare('INSERT INTO oauth_authorization_states (state, project_id, provider_name, redirect_uri, browser_session_hash, code_verifier, expires_at, intent, user_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(state, projectId, providerName, redirectUri, browserSessionHash, codeVerifier, new Date(Date.now() + 600_000).toISOString(),
        linkUserId ? 'link' : 'sign_in', linkUserId ?? null).run();
    return { authUrl: await this.getAuthUrl(env, projectId, providerName, redirectUri, state, codeChallenge), state };
  }

  /**
   * Take a link state: one issued to this account, for this provider and redirect, unused and in
   * time. A sign-in state is never accepted here.
   *
   * @returns The PKCE verifier of the state
   */
  async consumeLinkAuthorization(env: Env, projectId: string, providerName: string, redirectUri: string, state: string, userId: string): Promise<string> {
    const invalid = () => new AppError(400, 'This connection request is not valid or has expired. Start again.', 'INVALID_STATE');
    const record = await env.DB.prepare("SELECT code_verifier, expires_at FROM oauth_authorization_states WHERE state = ? AND project_id = ? AND provider_name = ? AND redirect_uri = ? AND intent = 'link' AND user_id = ? AND used_at IS NULL")
      .bind(state, projectId, providerName, redirectUri, userId).first<{ code_verifier: string; expires_at: string }>();
    if (!record || new Date(record.expires_at).getTime() < Date.now()) throw invalid();
    const consumed = await env.DB.prepare('UPDATE oauth_authorization_states SET used_at = CURRENT_TIMESTAMP WHERE state = ? AND used_at IS NULL').bind(state).run();
    if ((consumed.meta?.changes || 0) !== 1) throw invalid();
    return record.code_verifier;
  }

  async consumeAuthorization(env: Env, projectId: string, providerName: string, redirectUri: string, state: string, browserSession: string): Promise<string> {
    // Only a sign-in state signs in; a link state belongs to the account that started it.
    const record = await env.DB.prepare("SELECT code_verifier, browser_session_hash, expires_at FROM oauth_authorization_states WHERE state = ? AND project_id = ? AND provider_name = ? AND redirect_uri = ? AND intent = 'sign_in' AND used_at IS NULL")
      .bind(state, projectId, providerName, redirectUri).first<{ code_verifier: string; browser_session_hash: string; expires_at: string }>();
    if (!record || new Date(record.expires_at).getTime() < Date.now() || record.browser_session_hash !== await this.hashBrowserSession(browserSession)) {
      throw new BadRequestError('Invalid or expired OAuth state');
    }
    const consumed = await env.DB.prepare("UPDATE oauth_authorization_states SET used_at = CURRENT_TIMESTAMP WHERE state = ? AND used_at IS NULL").bind(state).run();
    if ((consumed.meta?.changes || 0) !== 1) throw new BadRequestError('OAuth state has already been used');
    return record.code_verifier;
  }

  /**
   * Handle OAuth callback and create/login user
   * @param env - Environment bindings
   * @param projectId - Project ID
   * @param providerName - Provider name
   * @param code - Authorization code
   * @param redirectUri - Redirect URI
   * @returns User and tokens
   */
  async handleCallback(
    env: Env,
    projectId: string,
    providerName: string,
    code: string,
    redirectUri: string,
    codeVerifier: string,
    deviceName?: string
  ): Promise<{ user: any; accessToken: string; refreshToken: string; accountCreated: boolean }> {
    const project = await projectService.getProject(env, projectId);
    if (!project) {
      throw new NotFoundError('Project not found');
    }
    const { userInfo, email, displayName, providerId, emailVerified } =
      await this.exchangeCode(env, project, providerName, code, redirectUri, codeVerifier);

    // Check if user exists with this OAuth identity
    let user = await providerIdentityService.findUserByProvider(
      env,
      projectId,
      project.userTableName,
      providerName,
      providerId,
    );

    // True when this sign-in opened a new account; the app says so.
    let accountCreated = false;

    if (!user) {
      // Check if user exists with this email
      user = await userService.getUserByEmail(env, project.userTableName, email);

      if (user) {
        if (!emailVerified) {
          throw new BadRequestError('Email already registered. Please login with password first.');
        }
        // The address belongs to an account that never confirmed it, so anyone may have registered
        // it. Nothing is linked, as for Apple; the member signs in with their password.
        if (!user.emailVerified) {
          throw new AuthenticationError(
            'This address is not confirmed yet. Sign in with your password, confirm your address, then connect Google from your account screen.'
          );
        }
        // An account that is not active must not collect a new way in.
        if (user.status && user.status !== 'active') {
          throw new AuthenticationError('Account is not active');
        }
        // Link this sign-in to the existing account, whatever else that account already has. The
        // password and the other way in stay as they are.
        user = await userService.updateUser(env, project.userTableName, user.id, {
          emailVerified: true,
        } as any);
        // A provider account that was deleted and made again keeps the same address and gets a new
        // id, so the account's old identity of this provider is replaced, as it always was.
        await providerIdentityService.link(env, projectId, user.id, providerName, providerId, {
          email,
          emailVerified,
          rawUserData: JSON.stringify(userInfo),
        }, true);
      } else {
        // Create new user
        user = await userService.createUser(env, project.userTableName, {
          email,
          password: '', // No password for OAuth users
          displayName,
        });
        if (emailVerified) user = await userService.updateUser(env, project.userTableName, user.id, { emailVerified: true } as any);
        await providerIdentityService.link(env, projectId, user.id, providerName, providerId, {
          email,
          emailVerified,
          rawUserData: JSON.stringify(userInfo),
        });
        accountCreated = true;
      }
    }
    if (user.status && user.status !== 'active') throw new BadRequestError('Account is not active');

    // Generate the same persisted, rotating refresh token used by password login.
    const jwtAccessToken = await jwtService.generateAccessToken(project, user.id, user.email);
    const refreshToken = await authService.issueRefreshToken(env, projectId, user.id, deviceName);

    return { user, accessToken: jwtAccessToken, refreshToken, accountCreated };
  }

  /**
   * Exchange an authorization code at the provider and read who the person is.
   */
  private async exchangeCode(
    env: Env,
    project: Project,
    providerName: string,
    code: string,
    redirectUri: string,
    codeVerifier: string,
  ): Promise<{ userInfo: any; email: string; displayName: string; providerId: string; emailVerified: boolean }> {
    const provider = await this.getProvider(env, project.id, providerName);
    if (!isAllowedRedirectUri(redirectUri, project.redirectUrls)) {
      throw new BadRequestError('Redirect URI is not allowed');
    }

    // Decrypt client secret if encrypted
    let clientSecret = provider.clientSecret;
    if (env.ENCRYPTION_KEY && clientSecret) {
      try {
        clientSecret = await decrypt(clientSecret, env.ENCRYPTION_KEY);
      } catch {
        // If decryption fails, assume it wasn't encrypted
      }
    }

    // Exchange code for token
    const tokenResponse = await fetch(provider.tokenUrl!, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: provider.clientId,
        client_secret: clientSecret,
        redirect_uri: redirectUri,
        grant_type: 'authorization_code',
        code_verifier: codeVerifier,
      }),
    });

    if (!tokenResponse.ok) {
      // The provider's OAuth error code (for example invalid_client for a wrong secret, invalid_grant for an expired
      // or reused code) is the only way to tell configuration from user problems. It carries no secret or token.
      const body = await tokenResponse.json().catch(() => ({})) as { error?: unknown };
      const reason = typeof body.error === 'string' && /^[a-z_]{1,40}$/.test(body.error) ? body.error : `http_${tokenResponse.status}`;
      console.error(JSON.stringify({ event: 'oauth_code_exchange_failed', projectId: project.id, provider: providerName, reason }));
      throw new BadRequestError(`Failed to exchange authorization code (${reason})`);
    }

    const tokenData = await tokenResponse.json() as any;
    const accessToken = tokenData.access_token;

    // Get user info from provider
    const userInfoResponse = await fetch(provider.userInfoUrl!, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });

    if (!userInfoResponse.ok) {
      throw new BadRequestError('Failed to fetch user info');
    }

    const userInfo = await userInfoResponse.json() as any;

    // Extract email and other info based on provider
    const email = this.extractEmail(userInfo, providerName);
    const displayName = this.extractDisplayName(userInfo, providerName);
    const providerId = this.extractProviderId(userInfo, providerName);

    if (!email) {
      throw new BadRequestError('Could not extract email from OAuth provider');
    }

    // Google reports `verified_email` (v2 userinfo) or `email_verified` (OpenID). Only a provider-verified email may
    // reach an existing account, the same rule as Sign in with Apple.
    const emailVerified = userInfo.verified_email === true || userInfo.email_verified === true;

    return { userInfo, email, displayName, providerId, emailVerified };
  }

  /**
   * Connect the provider identity behind an authorization code to the account that is signed in.
   * The state was already taken for this account. No session is made and no account is opened.
   */
  async linkProvider(
    env: Env,
    project: Project,
    user: User,
    providerName: 'google',
    code: string,
    redirectUri: string,
    codeVerifier: string,
  ): Promise<{ alreadyConnected: boolean }> {
    const { userInfo, email, providerId, emailVerified } =
      await this.exchangeCode(env, project, providerName, code, redirectUri, codeVerifier);
    if (!providerId) throw new BadRequestError('The provider did not say who signed in');
    return accountService.connectProvider(env, project, user, providerName, providerId, {
      email: email ? email.toLowerCase() : null,
      emailVerified,
      rawUserData: JSON.stringify(userInfo),
    });
  }

  private async hashBrowserSession(session: string): Promise<string> {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(session));
    return Array.from(new Uint8Array(digest)).map(byte => byte.toString(16).padStart(2, '0')).join('');
  }

  /**
   * Get OAuth provider configuration
   * @param env - Environment bindings
   * @param projectId - Project ID
   * @param providerName - Provider name
   * @returns Provider configuration
   */
  private async getProvider(
    env: Env,
    projectId: string,
    providerName: string
  ): Promise<OAuthProvider> {
    const db = drizzle(env.DB);

    const provider = await db
      .select()
      .from(projectOAuthProviders)
      .where(
        and(
          eq(projectOAuthProviders.projectId, projectId),
          eq(projectOAuthProviders.providerName, providerName as any)
        )
      )
      .get();

    if (!provider) {
      throw new NotFoundError('OAuth provider not configured');
    }

    return provider as unknown as OAuthProvider;
  }

  /**
   * List all OAuth providers for a project
   * @param env - Environment bindings
   * @param projectId - Project ID
   * @returns List of OAuth providers
   */
  async listProviders(env: Env, projectId: string): Promise<OAuthProvider[]> {
    const db = drizzle(env.DB);

    const providers = await db
      .select()
      .from(projectOAuthProviders)
      .where(eq(projectOAuthProviders.projectId, projectId))
      .all();

    return providers as unknown as OAuthProvider[];
  }

  /**
   * Update OAuth provider
   * @param env - Environment bindings
   * @param projectId - The project the provider belongs to
   * @param providerId - Provider ID
   * @param data - Update data; an omitted field keeps what is stored
   * @returns Updated provider
   */
  async updateProvider(
    env: Env,
    projectId: string,
    providerId: string,
    data: Partial<Omit<CreateOAuthProviderData, 'projectId' | 'providerName'>>
  ): Promise<OAuthProvider> {
    const db = drizzle(env.DB);
    const ofProject = and(eq(projectOAuthProviders.id, providerId), eq(projectOAuthProviders.projectId, projectId));

    const { scopes, additionalConfig, ...fields } = data;
    const updates = {
      ...fields,
      ...(scopes !== undefined && { scopes: JSON.stringify(scopes) }),
      ...(additionalConfig !== undefined && { additionalConfig: JSON.stringify(additionalConfig) }),
    };

    // Encrypt client secret if provided and encryption key available
    if (updates.clientSecret && env.ENCRYPTION_KEY) {
      updates.clientSecret = await encrypt(updates.clientSecret, env.ENCRYPTION_KEY);
    }

    // Update OAuth provider.
    // D1 does not reliably support Drizzle's .returning() clause, so we run
    // the UPDATE and then SELECT the row back by id.
    await db
      .update(projectOAuthProviders)
      .set(updates)
      .where(ofProject);

    const updated = await db
      .select()
      .from(projectOAuthProviders)
      .where(ofProject)
      .get();

    if (!updated) {
      throw new NotFoundError('OAuth provider not found');
    }

    return updated as unknown as OAuthProvider;
  }

  /**
   * Delete OAuth provider
   * @param env - Environment bindings
   * @param projectId - The project the provider belongs to
   * @param providerId - Provider ID
   */
  async deleteProvider(env: Env, projectId: string, providerId: string): Promise<void> {
    const db = drizzle(env.DB);
    const ofProject = and(eq(projectOAuthProviders.id, providerId), eq(projectOAuthProviders.projectId, projectId));

    const existing = await db.select().from(projectOAuthProviders).where(ofProject).get();
    if (!existing) throw new NotFoundError('OAuth provider not found');

    await db.delete(projectOAuthProviders).where(ofProject);
  }

  /**
   * Get default authorization URL for provider
   */
  private getDefaultAuthUrl(provider: string): string {
    const urls: Record<string, string> = {
      google: 'https://accounts.google.com/o/oauth2/v2/auth',
      github: 'https://github.com/login/oauth/authorize',
      microsoft: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
    };
    return urls[provider] || '';
  }

  /**
   * Get default token URL for provider
   */
  private getDefaultTokenUrl(provider: string): string {
    const urls: Record<string, string> = {
      google: 'https://oauth2.googleapis.com/token',
      github: 'https://github.com/login/oauth/access_token',
      microsoft: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
    };
    return urls[provider] || '';
  }

  /**
   * Get default user info URL for provider
   */
  private getDefaultUserInfoUrl(provider: string): string {
    const urls: Record<string, string> = {
      google: 'https://www.googleapis.com/oauth2/v2/userinfo',
      github: 'https://api.github.com/user',
      microsoft: 'https://graph.microsoft.com/v1.0/me',
    };
    return urls[provider] || '';
  }

  /**
   * Get default scopes for provider
   */
  private getDefaultScopes(provider: string): string[] {
    const scopes: Record<string, string[]> = {
      google: ['email', 'profile', 'openid'],
      github: ['user:email'],
      microsoft: ['openid', 'profile', 'email'],
    };
    return scopes[provider] || ['email'];
  }

  /**
   * Extract email from provider user info
   */
  private extractEmail(userInfo: any, provider: string): string {
    return userInfo.email || userInfo.mail || '';
  }

  /**
   * Extract display name from provider user info
   */
  private extractDisplayName(userInfo: any, provider: string): string {
    return userInfo.name || userInfo.displayName || userInfo.login || '';
  }

  /**
   * Extract provider user ID
   */
  private extractProviderId(userInfo: any, provider: string): string {
    return userInfo.id || userInfo.sub || userInfo.oid || '';
  }
}

// Export singleton instance
export const oauthService = new OAuthService();
