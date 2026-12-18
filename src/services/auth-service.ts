import { checkAccessSession } from './access-revocation';
import type { Env, RegisterData, LoginData, User, JWTPayload, SessionSummary } from '../types';
import { projectService } from './project-service';
import { userService } from './user-service';
import { jwtService } from './jwt-service';
import { auditService } from './audit-service';
import { rateLimitService } from './rate-limit-service';
import { hashPassword, verifyPassword, generateRefreshToken, hashToken } from '../utils/crypto';
import { AuthenticationError, AuthorizationError, NotFoundError } from '../utils/errors';
import { addSeconds, getTimestamp, getIpAddress, getUserAgent } from '../utils/helpers';
import { drizzle } from 'drizzle-orm/d1';
import { refreshTokens } from '../db/schema';
import { eq, and, gte, or } from 'drizzle-orm';

/**
 * Auth Service - Main authentication logic
 */

/**
 * How long a refresh token that was just replaced still works.
 *
 * The service replaces a refresh token as it answers. When the answer never reaches the client — a lost
 * connection, a phone that goes out of reach, an app that is closed while the request is in flight — the
 * client still holds the token that was just replaced. Its next refresh is refused, and a refusal looks
 * the same as a session that was really ended, so the member is signed out over a lost answer.
 *
 * Inside this window the replaced token still works, so the sign-in survives a lost answer. The window is
 * short on purpose: a token that was stolen is worth a little longer, and no longer. A sign-out and an
 * ended session are never undone this way.
 */
export const REFRESH_ROTATION_GRACE_SECONDS = 120;

/**
 * Whether a refresh token that was replaced is still inside the grace window.
 *
 * Only a token that was replaced by a refresh can come back this way. A sign-out ('user_logout'), a
 * session the member ended ('ended_by_member') and a revocation of every token ('all_tokens_revoked') are
 * final.
 *
 * @param token - The refresh token row
 * @param now - The time to measure against
 * @returns True when the token may still be used
 */
export function isInsideRotationGrace(
  token: { revokedReason: string | null; revokedAt: string | null },
  now: Date = new Date()
): boolean {
  if (token.revokedReason !== 'rotated' || !token.revokedAt) return false;
  const replacedAt = new Date(token.revokedAt).getTime();
  if (Number.isNaN(replacedAt)) return false;
  const age = now.getTime() - replacedAt;
  return age >= 0 && age <= REFRESH_ROTATION_GRACE_SECONDS * 1000;
}

/** The earliest time of replacement that is still inside the grace window. */
function rotationGraceStart(): string {
  return getTimestamp(addSeconds(new Date(), -REFRESH_ROTATION_GRACE_SECONDS));
}

export class AuthService {
  /**
   * Register a new user
   * @param env - Environment bindings
   * @param projectId - Project ID
   * @param data - Registration data
   * @param request - Request object for IP/UA
   * @returns User and tokens
   */
  async register(
    env: Env,
    projectId: string,
    data: RegisterData,
    request: Request
  ): Promise<{ user: User; accessToken: string; refreshToken: string }> {
    const ipAddress = getIpAddress(request);
    const userAgent = getUserAgent(request);

    // Check rate limit
    await rateLimitService.checkRateLimit(env, projectId, 'register', ipAddress, data.email);

    // Get project
    const project = await projectService.getProject(env, projectId);
    if (!project) {
      throw new NotFoundError('Project not found');
    }

    if (!project.enabled) {
      throw new AuthenticationError('Project is disabled');
    }

    try {
      // Hash password
      const passwordHash = await hashPassword(data.password);

      // Create user
      const user = await userService.createUser(env, project.userTableName, {
        email: data.email,
        password: data.password, // Will be ignored
        passwordHash,
        displayName: data.displayName,
      });

      // Generate tokens
      const accessToken = await jwtService.generateAccessToken(project, user.id, user.email);
      const refreshToken = await this.createRefreshToken(
        env,
        projectId,
        user.id,
        { ipAddress, userAgent, deviceName: data.deviceName }
      );

      // Record successful attempt
      await rateLimitService.recordAttempt(env, projectId, 'register', ipAddress, data.email, true, user.id);

      // Log audit event
      await auditService.logEvent(env, {
        projectId,
        eventType: 'user_created',
        eventStatus: 'success',
        userId: user.id,
        ipAddress,
        userAgent,
        eventData: { email: user.email, method: 'password' },
      });

      return { user, accessToken, refreshToken };
    } catch (error) {
      // Record failed attempt
      await rateLimitService.recordAttempt(
        env,
        projectId,
        'register',
        ipAddress,
        data.email,
        false,
        undefined,
        error instanceof Error ? error.message : 'Unknown error'
      );
      throw error;
    }
  }

  /**
   * Login a user
   * @param env - Environment bindings
   * @param projectId - Project ID
   * @param data - Login data
   * @param request - Request object
   * @returns User and tokens
   */
  async login(
    env: Env,
    projectId: string,
    data: LoginData,
    request: Request
  ): Promise<{ user: User; accessToken: string; refreshToken: string }> {
    const ipAddress = getIpAddress(request);
    const userAgent = getUserAgent(request);

    // Check rate limit
    await rateLimitService.checkRateLimit(env, projectId, 'login', ipAddress, data.email);

    // Get project
    const project = await projectService.getProject(env, projectId);
    if (!project) {
      throw new NotFoundError('Project not found');
    }

    if (!project.enabled) {
      throw new AuthenticationError('Project is disabled');
    }

    try {
      // Get user by email
      const user = await userService.getUserByEmail(env, project.userTableName, data.email);
      if (!user) {
        throw new AuthenticationError('Invalid credentials');
      }

      if (user.status !== 'active') {
        throw new AuthenticationError('Account is not active');
      }

      if (!user.passwordHash) {
        throw new AuthenticationError('Password authentication not set up. Please use OAuth.');
      }

      // Verify password
      const isValidPassword = await verifyPassword(data.password, user.passwordHash);
      if (!isValidPassword) {
        throw new AuthenticationError('Invalid credentials');
      }

      // Update last login
      await userService.updateLastLogin(env, project.userTableName, user.id);

      // Generate tokens
      const accessToken = await jwtService.generateAccessToken(project, user.id, user.email);
      const refreshToken = await this.createRefreshToken(
        env,
        projectId,
        user.id,
        { ipAddress, userAgent, deviceName: data.deviceName }
      );

      // Record successful attempt
      await rateLimitService.recordAttempt(env, projectId, 'login', ipAddress, data.email, true, user.id);

      // Clear previous failed attempts for this email
      await rateLimitService.clearAttempts(env, projectId, data.email);

      // Log audit event
      await auditService.logEvent(env, {
        projectId,
        eventType: 'user_login',
        eventStatus: 'success',
        userId: user.id,
        ipAddress,
        userAgent,
        eventData: { email: user.email, method: 'password' },
      });

      return { user, accessToken, refreshToken };
    } catch (error) {
      // Record failed attempt
      await rateLimitService.recordAttempt(
        env,
        projectId,
        'login',
        ipAddress,
        data.email,
        false,
        undefined,
        error instanceof Error ? error.message : 'Unknown error'
      );
      throw error;
    }
  }

  /**
   * Verify access token and get user
   * @param env - Environment bindings
   * @param projectId - Project ID
   * @param token - Access token
   * @returns User
   */
  async verifyToken(
    env: Env,
    projectId: string,
    token: string
  ): Promise<{ user: User; payload: JWTPayload }> {
    // Get project
    const project = await projectService.getProject(env, projectId);
    if (!project) {
      throw new NotFoundError('Project not found');
    }

    // Verify token
    const payload = await jwtService.verifyAccessToken(token, project.jwtSecret, project.jwtAlgorithm);
    await checkAccessSession(env, projectId, payload);

    // Get user
    const user = await userService.getUserById(env, project.userTableName, payload.sub);
    if (!user) {
      throw new AuthenticationError('User not found');
    }

    if (user.status !== 'active') {
      throw new AuthenticationError('Account is not active');
    }

    return { user, payload };
  }

  /**
   * Refresh access token using refresh token
   * @param env - Environment bindings
   * @param projectId - Project ID
   * @param refreshTokenValue - Refresh token
   * @returns New access token
   */
  async refreshToken(
    env: Env,
    projectId: string,
    refreshTokenValue: string
  ): Promise<{ accessToken: string; refreshToken: string }> {
    const db = drizzle(env.DB);

    // Hash the refresh token to find it
    const tokenHash = await hashToken(refreshTokenValue);

    // Find the refresh token, whether it is still in use or was replaced.
    const tokenRecord = await db
      .select()
      .from(refreshTokens)
      .where(
        and(
          eq(refreshTokens.projectId, projectId),
          eq(refreshTokens.tokenHash, tokenHash)
        )
      )
      .get();

    if (!tokenRecord) {
      throw new AuthenticationError('Invalid refresh token');
    }

    // A token that was replaced a moment ago may still be in the client's hands: the answer to the
    // refresh that replaced it can be lost on the way. Inside the grace window the token still works,
    // so a lost answer does not lose the sign-in. A sign-out and an ended session are never undone
    // this way.
    const alreadyReplaced = tokenRecord.revoked;
    if (alreadyReplaced && !isInsideRotationGrace(tokenRecord)) {
      throw new AuthenticationError('Invalid refresh token');
    }

    // Check expiration
    if (new Date(tokenRecord.expiresAt) < new Date()) {
      throw new AuthenticationError('Refresh token expired');
    }

    // Get project
    const project = await projectService.getProject(env, projectId);
    if (!project) {
      throw new NotFoundError('Project not found');
    }

    // Get user
    const user = await userService.getUserById(env, project.userTableName, tokenRecord.userId);
    if (!user) {
      throw new AuthenticationError('User not found');
    }

    // Suspended/deleted users must not be able to mint new tokens even
    // if their old refresh-token row is still valid. Suspended -> 403,
    // deleted -> 401 (matches the rest of the auth surface).
    assertUserCanRefresh(user);

    // Update last used
    await db
      .update(refreshTokens)
      .set({ lastUsedAt: getTimestamp() })
      .where(eq(refreshTokens.id, tokenRecord.id));

    // Generate new tokens
    const accessToken = await jwtService.generateAccessToken(project, user.id, user.email);
    const newRefreshToken = await this.createRefreshToken(
      env,
      projectId,
      user.id,
      {
        ipAddress: tokenRecord.ipAddress || undefined,
        userAgent: tokenRecord.userAgent || undefined,
        // The device keeps its name when the token is replaced, so the account can still say which
        // device this is.
        deviceName: tokenRecord.deviceName || undefined,
      }
    );

    // Optionally revoke old refresh token (rotation strategy).
    // A token that was replaced already stays replaced: replacing it again would push the grace window
    // forward, and the window must not grow while a client keeps losing answers.
    if (!alreadyReplaced) {
      await this.revokeRefreshToken(env, tokenRecord.id, 'rotated');
    }

    return { accessToken, refreshToken: newRefreshToken };
  }

  /**
   * Logout user by revoking refresh token
   * @param env - Environment bindings
   * @param refreshTokenValue - Refresh token to revoke
   */
  async logout(env: Env, refreshTokenValue: string): Promise<void> {
    const db = drizzle(env.DB);
    const tokenHash = await hashToken(refreshTokenValue);

    const tokenRecord = await db
      .select()
      .from(refreshTokens)
      .where(eq(refreshTokens.tokenHash, tokenHash))
      .get();

    if (tokenRecord) {
      await this.revokeRefreshToken(env, tokenRecord.id, 'user_logout');
      await this.closeRotationGrace(env, tokenRecord.projectId, tokenRecord.userId, 'user_logout');
    }
  }

  /** Issue a persisted refresh token for a successful non-password authentication flow. */
  async issueRefreshToken(
    env: Env,
    projectId: string,
    userId: string,
    deviceName?: string
  ): Promise<string> {
    return this.createRefreshToken(env, projectId, userId, { deviceName });
  }

  /**
   * Create a refresh token
   * @param env - Environment bindings
   * @param projectId - Project ID
   * @param userId - User ID
   * @param metadata - Token metadata
   * @returns Refresh token value
   */
  private async createRefreshToken(
    env: Env,
    projectId: string,
    userId: string,
    metadata: {
      ipAddress?: string;
      userAgent?: string;
      deviceName?: string;
    }
  ): Promise<string> {
    const db = drizzle(env.DB);

    // Get project for expiry config
    const project = await projectService.getProject(env, projectId);
    if (!project) {
      throw new NotFoundError('Project not found');
    }

    // Generate refresh token
    const token = generateRefreshToken();
    const tokenHash = await hashToken(token);

    // Calculate expiry
    const expiresAt = addSeconds(new Date(), project.refreshTokenExpirySeconds);

    // Store refresh token
    await db.insert(refreshTokens).values({
      projectId,
      userId,
      tokenHash,
      deviceName: metadata.deviceName || null,
      userAgent: metadata.userAgent || null,
      ipAddress: metadata.ipAddress || null,
      expiresAt: expiresAt.toISOString(),
      revoked: false,
    });

    return token;
  }

  /**
   * Revoke a refresh token
   * @param env - Environment bindings
   * @param tokenId - Token ID
   * @param reason - Revocation reason
   */
  private async revokeRefreshToken(
    env: Env,
    tokenId: string,
    reason: string
  ): Promise<void> {
    const db = drizzle(env.DB);

    await db
      .update(refreshTokens)
      .set({
        revoked: true,
        revokedAt: getTimestamp(),
        revokedReason: reason,
      })
      .where(eq(refreshTokens.id, tokenId));
  }

  /**
   * End the grace window for a member, so that no token that was just replaced brings an ended session back.
   *
   * A token does not name the one it replaced, so the window ends on every device of the member. A device
   * that lost its answer in these same two minutes has to sign in again.
   */
  private async closeRotationGrace(
    env: Env,
    projectId: string,
    userId: string,
    reason: string
  ): Promise<void> {
    await drizzle(env.DB)
      .update(refreshTokens)
      .set({ revokedReason: reason })
      .where(
        and(
          eq(refreshTokens.projectId, projectId),
          eq(refreshTokens.userId, userId),
          eq(refreshTokens.revokedReason, 'rotated'),
          gte(refreshTokens.revokedAt, rotationGraceStart())
        )
      );
  }

  /**
   * Revoke all refresh tokens for a user, and those that were just replaced and still work
   * @param env - Environment bindings
   * @param projectId - Project ID
   * @param userId - User ID
   */
  async revokeAllUserTokens(
    env: Env,
    projectId: string,
    userId: string
  ): Promise<void> {
    if (projectId === 'calisthenics_care') {
      // Commit refresh revocation and the access cutoff together, even with zero live refresh sessions.
      await env.DB.batch([
        env.DB.prepare(`UPDATE refresh_tokens SET revoked = 1, revoked_at = ?, revoked_reason = 'all_tokens_revoked'
          WHERE project_id = ? AND user_id = ?
          AND (revoked = 0 OR (revoked_reason = 'rotated' AND revoked_at >= ?))`)
          .bind(getTimestamp(), projectId, userId, rotationGraceStart()),
        env.DB.prepare(`INSERT INTO access_revocations (project_id, user_id, revoked_through)
          VALUES (?, ?, unixepoch()) ON CONFLICT(project_id, user_id) DO UPDATE SET
          revoked_through = max(revoked_through, excluded.revoked_through)`).bind(projectId, userId),
      ]);
      return;
    }
    const db = drizzle(env.DB);

    await db
      .update(refreshTokens)
      .set({
        revoked: true,
        revokedAt: getTimestamp(),
        revokedReason: 'all_tokens_revoked',
      })
      .where(
        and(
          eq(refreshTokens.projectId, projectId),
          eq(refreshTokens.userId, userId),
          or(
            eq(refreshTokens.revoked, false),
            and(eq(refreshTokens.revokedReason, 'rotated'), gte(refreshTokens.revokedAt, rotationGraceStart()))
          )
        )
      );
  }

  /**
   * The sessions a member is signed in on: the devices, when each was last used and when it started.
   *
   * Only the sessions that are still live are returned; a revoked or expired one is gone.
   */
  async listSessions(
    env: Env,
    projectId: string,
    userId: string
  ): Promise<SessionSummary[]> {
    const db = drizzle(env.DB);

    const records = await db
      .select()
      .from(refreshTokens)
      .where(
        and(
          eq(refreshTokens.projectId, projectId),
          eq(refreshTokens.userId, userId),
          eq(refreshTokens.revoked, false)
        )
      )
      .all();

    const now = Date.now();
    return (records as unknown as SessionSummary[]).filter(
      (session) => new Date(session.expiresAt).getTime() > now
    );
  }

  /**
   * End one session of a member, by its id. A session that belongs to another account is not touched.
   */
  async revokeSession(
    env: Env,
    projectId: string,
    userId: string,
    sessionId: string
  ): Promise<boolean> {
    const db = drizzle(env.DB);

    const session = await db
      .select()
      .from(refreshTokens)
      .where(
        and(
          eq(refreshTokens.projectId, projectId),
          eq(refreshTokens.userId, userId),
          eq(refreshTokens.id, sessionId)
        )
      )
      .get();

    if (!session) return false;

    await this.revokeRefreshToken(env, session.id, 'ended_by_member');
    await this.closeRotationGrace(env, projectId, userId, 'ended_by_member');
    return true;
  }

  /**
   * End every session of a member except the one the request came from. The session that stays is named by its
   * token; without one, every session ends.
   *
   * @returns How many sessions ended, how many were signed in before and how many are signed in after
   */
  async endOtherSessions(
    env: Env,
    projectId: string,
    userId: string,
    keepToken?: string
  ): Promise<{ ended: number; signedInBefore: number; signedInAfter: number }> {
    const db = drizzle(env.DB);
    const keepHash = keepToken ? await hashToken(keepToken) : null;

    const records = await db
      .select()
      .from(refreshTokens)
      .where(
        and(
          eq(refreshTokens.projectId, projectId),
          eq(refreshTokens.userId, userId),
          eq(refreshTokens.revoked, false)
        )
      )
      .all();

    const now = Date.now();
    const isSignedIn = (session: SessionSummary) => new Date(session.expiresAt).getTime() > now;

    let ended = 0;
    let signedInBefore = 0;
    let signedInAfter = 0;

    for (const session of records as unknown as SessionSummary[]) {
      const signedIn = isSignedIn(session);
      if (signedIn) signedInBefore += 1;

      if (keepHash && session.tokenHash === keepHash) {
        // The session that stays is only a session that is still signed in.
        if (signedIn) signedInAfter += 1;
        continue;
      }
      await this.revokeRefreshToken(env, session.id, 'ended_by_member');
      ended += 1;
    }
    await this.closeRotationGrace(env, projectId, userId, 'ended_by_member');

    return { ended, signedInBefore, signedInAfter };
  }
}

/**
 * Gate a refresh-token user lookup against their account status.
 *
 * - suspended -> AuthorizationError (403): the user *was* authenticated;
 *   we're refusing service while the suspension is in effect.
 * - deleted   -> AuthenticationError (401): no usable identity remains.
 * - active    -> no-op.
 *
 * Used by authService.refreshToken and exposed so it can be tested
 * without spinning up the full Drizzle refresh-token query chain.
 */
export function assertUserCanRefresh(user: User): void {
  if (user.status === 'suspended') {
    throw new AuthorizationError('Account is suspended');
  }
  if (user.status === 'deleted') {
    throw new AuthenticationError('Account has been deleted');
  }
}

// Export singleton instance
export const authService = new AuthService();