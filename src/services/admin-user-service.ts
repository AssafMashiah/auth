import type { Env, User } from '../types';
import { NotFoundError, BadRequestError } from '../utils/errors';
import { describeFailure, withoutAddresses } from '../utils/helpers';
import { userService } from './user-service';
import { providerIdentityService, type ProviderIdentity } from './provider-identity-service';
import { projectService } from './project-service';
import { passwordResetService } from './password-reset-service';
import { emailService } from './email-service';
import { emailConfirmationService } from './email-confirmation-service';
import { rateLimitService } from './rate-limit-service';
import { auditService } from './audit-service';

/**
 * Admin user management helpers.
 *
 * These functions back the A1-A4 admin endpoints in src/index.ts. The HTTP
 * routes stay thin wrappers that call these helpers, so the business logic
 * (provider mapping, status transitions, audit logging) is testable in
 * isolation.
 */

export interface UserListRow {
  id: string;
  email: string;
  displayName: string | null;
  status: User['status'];
  lastLoginAt: string | null;
  providers: string[];
}

export interface UserProviderEntry {
  provider: string;
  linkedAt: string;
}

/**
 * Who acted on an account, and where the call came from.
 *
 * The console's routes act as an admin of the console; the service's routes act as the service itself.
 * The record of the action says which one it was.
 */
export interface AdminActionContext {
  /** Who acted: the console's admin, or the service. */
  actor?: 'admin' | 'service';
  /** The address the call came from. */
  ipAddress?: string;
  /** The client the call came from. */
  userAgent?: string;
  /**
   * True when the caller writes the record of the action itself.
   *
   * The service's route writes the row itself, so that a call that was refused leaves a row too, and
   * so that one call never leaves two rows. When this is true, this function writes no row.
   */
  callerWritesTheRecord?: boolean;
}

/**
 * What happened when the confirmation message was sent again.
 *
 * A confirmed address is not a failure of the service: nothing was tried, and nothing is written down
 * as a failure. The caller decides what to answer.
 */
export type ResendVerificationOutcome =
  | { sent: true; userId: string }
  | { sent: false; reason: 'already_verified' };

export interface UserDetailRow extends Omit<UserListRow, 'providers'> {
  providers: UserProviderEntry[];
  emailVerified: boolean;
  phoneVerified: boolean;
  avatarUrl: string | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * Compute the list-view providers array (string array, deduped, no nulls).
 *
 * Rules:
 * - "password" included if passwordHash is set
 * - Every linked provider identity included (google, apple, ...)
 * - Order: password first, then the provider identities
 */
export function computeProviders(
  user: Pick<User, 'passwordHash'>,
  identities: ProviderIdentity[] = [],
): string[] {
  const out: string[] = [];
  if (user.passwordHash) {
    out.push('password');
  }
  for (const identity of identities) {
    if (!out.includes(identity.provider)) {
      out.push(identity.provider);
    }
  }
  return out;
}

/**
 * Format a user row for the admin list endpoint (A1).
 */
export function formatUserListRow(user: User, identities: ProviderIdentity[] = []): UserListRow {
  return {
    id: user.id,
    email: user.email,
    displayName: user.displayName,
    status: user.status,
    lastLoginAt: user.lastLoginAt,
    providers: computeProviders(user, identities),
  };
}

/**
 * Format a user row for the admin detail endpoint (A2) with expanded
 * providers (provider + linkedAt). The link time is the moment the provider
 * identity was linked, not the moment the account was made.
 */
export function formatUserDetailRow(user: User, identities: ProviderIdentity[] = []): UserDetailRow {
  const providers: UserProviderEntry[] = [];
  if (user.passwordHash) {
    providers.push({ provider: 'password', linkedAt: user.createdAt });
  }
  for (const identity of identities) {
    providers.push({ provider: identity.provider, linkedAt: identity.linkedAt });
  }

  return {
    id: user.id,
    email: user.email,
    displayName: user.displayName,
    status: user.status,
    lastLoginAt: user.lastLoginAt,
    providers,
    emailVerified: user.emailVerified,
    phoneVerified: user.phoneVerified,
    avatarUrl: user.avatarUrl,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
  };
}

/**
 * Change a user's status (active <-> suspended). Rejects "deleted" via
 * API; admin should use the dedicated DELETE flow.
 *
 * Returns the updated user in A1 list-row shape.
 */
export async function changeUserStatus(
  env: Env,
  projectId: string,
  tableName: string,
  userId: string,
  args: { status: 'active' | 'suspended' | 'deleted'; reason?: string },
  context: AdminActionContext = {}
): Promise<UserListRow> {
  if (args.status === 'deleted') {
    throw new BadRequestError('Use the delete flow to mark a user deleted');
  }

  const previous = await userService.getUserById(env, tableName, userId);
  if (!previous) {
    throw new NotFoundError('User not found');
  }

  const updated = await userService.updateUser(env, tableName, userId, {
    status: args.status,
  });

  // The caller may write the record of the action itself, so that one call never leaves two
  // rows and a call that was refused leaves a row too.
  if (!context.callerWritesTheRecord) {
    await auditService.logEvent(env, {
      projectId,
      // audit_logs only accepts listed event types; a status change is an admin action with the change in its data.
      eventType: 'admin_action',
      eventStatus: 'success',
      userId,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
      eventData: {
        action: 'user_status_changed',
        from: previous.status,
        to: args.status,
        // An empty reason is a reason: it is recorded as it is.
        reason: args.reason ?? null,
        // The service says who it is, so the record of the action says it too.
        ...(context.actor ? { actor: context.actor, projectId } : {}),
      },
    });
  }

  const identities = await providerIdentityService.list(env, projectId, userId);
  return formatUserListRow(updated, identities);
}

/**
 * Initiate a password reset on behalf of a user (admin action).
 *
 * Bypasses the password_reset rate limit (the caller is an authenticated
 * admin). Writes an audit log entry. Returns only a generic message
 * (never the token or URL).
 */
export async function initiateAdminPasswordReset(
  env: Env,
  projectId: string,
  tableName: string,
  userId: string,
  meta: { ipAddress?: string; userAgent?: string; adminUserId: string }
): Promise<{ message: string }> {
  const project = await projectService.getProject(env, projectId);
  if (!project) {
    throw new NotFoundError('Project not found');
  }

  const user = await userService.getUserById(env, tableName, userId);
  if (!user) {
    throw new NotFoundError('User not found');
  }

  const { token } = await passwordResetService.createResetToken(
    env,
    projectId,
    user.id,
    user.email
  );

  const baseUrl = project.siteUrl || env.PASSWORD_RESET_BASE_URL;
  if (!baseUrl) {
    throw new Error(
      'No siteUrl configured for project and no PASSWORD_RESET_BASE_URL env variable set'
    );
  }
  const resetUrl = `${baseUrl}/reset-password?token=${token}`;

  await emailService.sendPasswordResetEmail(
    env,
    user.email,
    resetUrl,
    project.name,
    projectId
  );

  await auditService.logEvent(env, {
    projectId,
    eventType: 'password_reset_requested',
    eventStatus: 'success',
    userId: user.id,
    adminUserId: meta.adminUserId,
    ipAddress: meta.ipAddress ?? undefined,
    userAgent: meta.userAgent ?? undefined,
    eventData: { targetUserId: user.id, initiatedBy: 'admin' },
  });

  return { message: 'Reset email sent' };
}

/**
 * Send the confirmation message again, to an account of the project.
 *
 * The console's route and the service's route both come here, so the two behave the same way: the
 * address is held to the same limit, and a confirmed address is refused the same way.
 *
 * @returns Whether the message went out, and the account it went to
 * @throws When the project or the account is not there
 */
export async function resendVerificationEmail(
  env: Env,
  projectId: string,
  userId: string,
  context: { ipAddress?: string; userAgent?: string } = {}
): Promise<ResendVerificationOutcome> {
  // The caller knows where the call came from; 'unknown' is the word for a call that does not say.
  const ipAddress = context.ipAddress ?? 'unknown';
  const userAgent = context.userAgent;

  const project = await projectService.getProject(env, projectId);
  if (!project) {
    throw new NotFoundError('Project not found');
  }

  const user = await userService.getUserById(env, project.userTableName, userId);
  if (!user) {
    throw new NotFoundError('User not found');
  }

  try {
    // Check rate limiting for email resend. The rule is about one address, so the address of the
    // member is what is held to it.
    await rateLimitService.checkRateLimit(env, projectId, 'register', ipAddress, user.email);

    // A confirmed address has nothing to confirm: the message is not sent again.
    if (user.emailVerified) {
      return { sent: false, reason: 'already_verified' };
    }

    // Create new confirmation token
    const { token } = await emailConfirmationService.createConfirmationToken(
      env,
      projectId,
      user.id,
      user.email
    );

    // Generate confirmation URL - prioritize project.siteUrl over env variable
    const baseUrl = project.siteUrl || env.EMAIL_CONFIRMATION_BASE_URL;
    if (!baseUrl) {
      throw new Error('No siteUrl configured for project and no EMAIL_CONFIRMATION_BASE_URL env variable set');
    }
    const confirmationUrl = `${baseUrl}/confirm-email?token=${token}`;

    // Send confirmation email
    await emailService.sendConfirmationEmail(
      env,
      user.email,
      project.name,
      confirmationUrl,
      projectId
    );

    // Record successful attempt. The account's id is written in the address column, as the
    // console's route has always written it; the limit above is checked with the address.
    await rateLimitService.recordAttempt(
      env,
      projectId,
      'register',
      ipAddress,
      user.id,
      true,
      user.id
    );

    // Log audit event. The row says which account and which action, and no address: the address
    // of a member does not stay behind in the record.
    await auditService.logEvent(env, {
      projectId,
      eventType: 'email_confirmation_requested',
      eventStatus: 'success',
      userId,
      ipAddress,
      userAgent,
      eventData: { action: 'resend' },
    });

    console.log('The confirmation message was sent again for the account');

    return { sent: true, userId: user.id };
  } catch (error: any) {
    // Log audit event for failure. The mail layer may quote the address it refused: the record
    // never keeps an address. A failure that is not an Error has no message: the reason is written
    // as it is, and the failure that came is the one that goes out. The words of the failure are
    // taken in a way that cannot throw, so that a failure that has no words does not replace the
    // failure that came and leave no row behind.
    const reason = describeFailure(error);
    await auditService.logEvent(env, {
      projectId,
      eventType: 'email_confirmation_requested',
      eventStatus: 'failure',
      userId,
      ipAddress,
      userAgent,
      eventData: { action: 'resend', error: withoutAddresses(reason) },
    });

    throw error;
  }
}
