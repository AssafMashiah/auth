import { drizzle } from 'drizzle-orm/d1';
import { and, eq } from 'drizzle-orm';
import { nanoid } from 'nanoid';
import { oneTimeTokens } from '../db/schema';
import type { CreateAuditLogData, Env, Project, User } from '../types';
import { hashPassword, hashToken, verifyPassword } from '../utils/crypto';
import { AppError, AuthenticationError, BadRequestError, ConflictError, NotFoundError } from '../utils/errors';
import { accountEventEmailService } from './account-event-email-service';
import { accountScrubService } from './account-scrub-service';
import { auditService } from './audit-service';
import { authService } from './auth-service';
import { emailConfirmationService } from './email-confirmation-service';
import { emailService } from './email-service';
import { projectService } from './project-service';
import { providerIdentityService, type ProviderIdentityDetails } from './provider-identity-service';
import { appleGrantService, type AppleGrant } from './apple-grant-service';
import { userService } from './user-service';

/** A way in. One person, one account, however they came in. */
export type WayInType = 'password' | 'google' | 'apple';

export interface WayIn {
  type: WayInType;
  connected: boolean;
  /** The address a connected provider identity is bound to. */
  detail?: string;
}

export interface Device {
  id: string;
  deviceName: string | null;
  userAgent: string | null;
  lastUsedAt: string | null;
  createdAt: string | null;
  /** True for the device the request came from. */
  current: boolean;
}

export interface AccountSummary {
  user: {
    id: string;
    email: string;
    emailVerified: boolean;
    displayName: string | null;
    status: string;
    createdAt: string;
  };
  waysIn: WayIn[];
  devices: Device[];
  /** How the grant at Apple stands for this account. */
  appleGrant: AppleGrant;
}

export interface SetPasswordInput {
  /** Required when the account already has a password. */
  currentPassword?: string;
  newPassword: string;
  /** The session that stays signed in; every other session ends. */
  keepSessionToken?: string;
}

export interface DeleteAccountInput {
  /** The password, when the account has one. */
  password?: string;
}

/**
 * What happened when every session of an account ended.
 *
 * The shape is the one the password path uses, so the two say the same thing: how many sessions the
 * account had, how many are left, and whether the account was told. The record of the action holds it.
 */
export interface EndAllSessionsResult {
  /** How many live sessions were signed in before and are ended now. */
  ended: number;
  /** How many sessions the account had before. */
  signedInBefore: number;
  /** How many sessions the account has now. */
  signedInAfter: number;
  /** True when the account was told that every device was signed out. */
  notified: boolean;
}

const EMAIL_CHANGE_TOKEN_TYPE = 'email_change' as const;
const EMAIL_CHANGE_TTL_SECONDS = 86400; // 24 hours
const PROVIDERS: WayInType[] = ['google', 'apple'];
/** How a member names the identity of each provider. */
const PROVIDER_LABELS: Record<'google' | 'apple', { identity: string }> = {
  google: { identity: 'Google account' },
  apple: { identity: 'Apple ID' },
};

/**
 * Account Service - the member's own account surface.
 *
 * One person is one account, whichever way they come in. The account holds a list of ways in: a password and the
 * provider identities bound to it. Everything here works on the account that is signed in; it never reaches another
 * account's records.
 */
export class AccountService {
  /**
   * The account, the ways in connected to it and the devices signed in to it.
   */
  async summary(
    env: Env,
    project: Project,
    user: User,
    currentDeviceName?: string | null
  ): Promise<AccountSummary> {
    const sessions = await authService.listSessions(env, project.id, user.id);
    const identities = await providerIdentityService.list(env, project.id, user.id);

    const waysIn: WayIn[] = [{ type: 'password', connected: !!user.passwordHash }];
    for (const provider of PROVIDERS) {
      const identity = identities.find(item => item.provider === provider);
      waysIn.push({
        type: provider,
        connected: !!identity,
        // The address the provider shared (the private relay address for a hidden Apple address),
        // and the account's own address when the provider shared none.
        ...(identity ? { detail: identity.email || user.email } : {}),
      });
    }

    return {
      user: {
        id: user.id,
        email: user.email,
        emailVerified: user.emailVerified,
        displayName: user.displayName,
        status: user.status,
        createdAt: user.createdAt,
      },
      waysIn,
      devices: sessions.map((session) => ({
        id: session.id,
        deviceName: session.deviceName,
        userAgent: session.userAgent,
        lastUsedAt: session.lastUsedAt,
        createdAt: session.createdAt,
        current: !!currentDeviceName && session.deviceName === currentDeviceName,
      })),
      appleGrant: await appleGrantService.appleGrantStatus(env, project.id, user.id),
    };
  }

  /**
   * Set a first password on an account that has none, or change the one there is. Every other session ends; the
   * session the request came from stays signed in.
   */
  async setPassword(
    env: Env,
    project: Project,
    user: User,
    input: SetPasswordInput,
    context: { ipAddress?: string; userAgent?: string } = {}
  ): Promise<{ user: User }> {
    if (user.passwordHash) {
      if (!input.currentPassword) {
        throw new AuthenticationError('Your current password is required to change it');
      }
      const matches = await verifyPassword(input.currentPassword, user.passwordHash);
      if (!matches) {
        throw new AuthenticationError('Your current password is not correct');
      }
    }

    const passwordHash = await hashPassword(input.newPassword);
    const updated = await userService.updateUser(env, project.userTableName, user.id, {
      passwordHash,
    });

    const { ended, signedInBefore, signedInAfter } = await authService.endOtherSessions(
      env,
      project.id,
      user.id,
      input.keepSessionToken
    );

    await auditService.logEvent(env, {
      projectId: project.id,
      eventType: 'password_changed',
      eventStatus: 'success',
      userId: user.id,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
      eventData: { firstPassword: !user.passwordHash, sessionsEnded: ended },
    });

    // The account is told that its password changed. A notice that fails does not fail the change.
    await accountEventEmailService.sendAccountEventEmail(env, {
      projectId: project.id,
      userId: user.id,
      to: updated.email,
      template: 'password_changed',
    });

    // When every signed-in session went, the one the request came from among them, the account is told that too.
    if (signedInBefore > 0 && signedInAfter === 0) {
      await accountEventEmailService.sendAccountEventEmail(env, {
        projectId: project.id,
        userId: user.id,
        to: updated.email,
        template: 'sessions_ended',
      });
    }

    return { user: updated };
  }

  /**
   * Ask for a new address. The sign-in name changes only when the link is used; the old address is told, so a member
   * who changed it by accident finds out.
   */
  async requestEmailChange(
    env: Env,
    project: Project,
    user: User,
    newEmail: string
  ): Promise<{ pendingEmail: string }> {
    const normalised = newEmail.trim().toLowerCase();

    if (normalised === user.email.toLowerCase()) {
      throw new BadRequestError('That is the address you already use');
    }
    const taken = await userService.getUserByEmail(env, project.userTableName, normalised);
    if (taken) {
      throw new ConflictError('That address is already used by another account');
    }

    const token = nanoid(32);
    const tokenHash = await hashToken(token);
    const now = Math.floor(Date.now() / 1000);
    const db = drizzle(env.DB);
    await db.insert(oneTimeTokens).values({
      projectId: project.id,
      userId: user.id,
      email: normalised,
      tokenHash,
      tokenType: EMAIL_CHANGE_TOKEN_TYPE,
      payload: JSON.stringify({ previousEmail: user.email }),
      expiresAt: now + EMAIL_CHANGE_TTL_SECONDS,
      usedAt: null,
      createdAt: now,
      attempts: 0,
    });

    const baseUrl = project.siteUrl || env.EMAIL_CONFIRMATION_BASE_URL;
    if (!baseUrl) {
      throw new BadRequestError('No site address is configured for this project');
    }
    const confirmationUrl = `${baseUrl}/confirm-email-change?token=${token}`;

    // The new address gets the link that changes the sign-in name.
    await emailService.sendProjectTemplate(env, normalised, project.id, 'email_change', {
      project_name: project.name,
      app_name: project.name,
      action_url: confirmationUrl,
      confirmation_url: confirmationUrl,
      new_email: normalised,
      old_email: user.email,
    });

    // The old address is told, so a change by accident is found out.
    await emailService.sendProjectTemplate(env, user.email, project.id, 'email_changed', {
      project_name: project.name,
      app_name: project.name,
      new_email: normalised,
      old_email: user.email,
    });

    await auditService.logEvent(env, {
      projectId: project.id,
      eventType: 'email_change_requested',
      eventStatus: 'success',
      userId: user.id,
      eventData: { previousEmail: user.email, newEmail: normalised },
    });

    return { pendingEmail: normalised };
  }

  /**
   * Apply the change the link carries. The history, the plan and the backup stay where they are; only the sign-in
   * name and where the messages go change.
   */
  async confirmEmailChange(
    env: Env,
    projectId: string,
    token: string
  ): Promise<{ email: string; previousEmail: string }> {
    const db = drizzle(env.DB);
    const tokenHash = await hashToken(token);
    const record = await db
      .select()
      .from(oneTimeTokens)
      .where(
        and(
          eq(oneTimeTokens.projectId, projectId),
          eq(oneTimeTokens.tokenHash, tokenHash),
          eq(oneTimeTokens.tokenType, EMAIL_CHANGE_TOKEN_TYPE)
        )
      )
      .get();

    if (!record) throw new AuthenticationError('This link is not valid');
    if (record.usedAt !== null) throw new AuthenticationError('This link has already been used');
    const now = Math.floor(Date.now() / 1000);
    if (now > record.expiresAt) throw new AuthenticationError('This link has expired');

    const payload = record.payload ? JSON.parse(record.payload) : {};
    const previousEmail: string = payload.previousEmail || record.email;

    const project = await projectService.getProject(env, projectId);
    if (!project) throw new NotFoundError('Project not found');

    // The state of the account before the change: the address it had was confirmed in its own
    // time, and the notice to that address depends on it. The flag of the account is true from
    // now on, so it cannot answer for the address that is left.
    const before = await userService.getUserById(env, project.userTableName, record.userId as string);
    const previousAddressWasConfirmed = !!before?.emailVerified;

    await userService.updateUser(env, project.userTableName, record.userId as string, {
      email: record.email,
      emailVerified: true,
    });

    await db
      .update(oneTimeTokens)
      .set({ usedAt: now })
      .where(eq(oneTimeTokens.id, record.id));

    await auditService.logEvent(env, {
      projectId,
      eventType: 'email_changed',
      eventStatus: 'success',
      userId: record.userId as string,
      eventData: { previousEmail, newEmail: record.email },
    });

    // Both addresses are told: the new one that it is the sign-in name now, the old one that it moved.
    await accountEventEmailService.sendAccountEventEmail(env, {
      projectId,
      userId: record.userId as string,
      to: record.email,
      template: 'address_changed',
    });
    // The old address is told only when it was confirmed: an address nobody confirmed is not the
    // address of the account, and a notice to it would tell a stranger that the account moved.
    await accountEventEmailService.sendAccountEventEmail(env, {
      projectId,
      userId: record.userId as string,
      to: previousEmail,
      template: 'address_changed',
      addressConfirmed: previousAddressWasConfirmed,
    });

    return { email: record.email, previousEmail };
  }

  /**
   * Connect a provider identity the member has just proved to the account that is signed in.
   *
   * The provider's address does not have to match the account's: the member is signed in, and the
   * provider proved the identity. Two existing accounts are never merged and nothing moves between
   * accounts, so an identity that already signs in to another account is refused, and so is a second
   * identity of the same provider. The account's own address stays as it is.
   *
   * @returns True when the identity was already connected to this account
   */
  async connectProvider(
    env: Env,
    project: Project,
    user: User,
    provider: 'google' | 'apple',
    providerUserId: string,
    details: ProviderIdentityDetails,
  ): Promise<{ alreadyConnected: boolean }> {
    const label = PROVIDER_LABELS[provider];
    const existing = await providerIdentityService.findByProvider(env, project.id, provider, providerUserId);
    if (existing && existing.userId !== user.id) {
      throw new AppError(
        409,
        `This ${label.identity} already signs in to another account. Sign in with it and delete that account first, or use a different ${label.identity}.`,
        'IDENTITY_IN_USE',
      );
    }
    if (!existing) {
      const forAccount = await providerIdentityService.findForUser(env, project.id, user.id, provider);
      if (forAccount) {
        throw new AppError(
          409,
          `This account is already connected to a different ${label.identity}. Disconnect it first, then connect this one.`,
          'PROVIDER_ALREADY_CONNECTED',
        );
      }
    }

    // Connecting it again only refreshes what the provider told us.
    await providerIdentityService.link(env, project.id, user.id, provider, providerUserId, details);
    if (existing) return { alreadyConnected: true };

    await auditService.logEvent(env, {
      projectId: project.id,
      eventType: 'oauth_linked',
      eventStatus: 'success',
      userId: user.id,
      eventData: { provider, via: 'account' },
    });
    return { alreadyConnected: false };
  }

  /**
   * Remove a provider identity from the account. Refused when the account would be left with no way in:
   * the password counts, and so does another provider identity.
   *
   * When the way in is Apple, the grant at Apple is ended first, if Apple allows it. The way in
   * comes off either way: the answer tells the member the truth about the grant.
   */
  async disconnectProvider(
    env: Env,
    project: Project,
    user: User,
    provider: string
  ): Promise<{ user: User; appleGrant: AppleGrant }> {
    if (!PROVIDERS.includes(provider as WayInType)) {
      throw new BadRequestError('That is not a way in to disconnect');
    }
    const identity = await providerIdentityService.findForUser(env, project.id, user.id, provider);
    if (!identity) {
      throw new BadRequestError(`${provider} is not connected to this account`);
    }
    const anotherWayIn = await providerIdentityService.hasWayInBesides(env, project.id, user, provider);
    if (!anotherWayIn) {
      throw new BadRequestError(
        'Set a password before you disconnect this, or you will not be able to sign in again'
      );
    }

    let appleGrant: AppleGrant;
    if (provider === 'apple') {
      const outcome = await this.endGrantAtApple(env, project.id, user.id);
      appleGrant = { status: outcome.status, endedAt: outcome.endedAt };
    } else {
      appleGrant = await appleGrantService.appleGrantStatus(env, project.id, user.id);
    }

    await providerIdentityService.remove(env, project.id, user.id, provider);

    await auditService.logEvent(env, {
      projectId: project.id,
      eventType: 'oauth_unlinked',
      eventStatus: 'success',
      userId: user.id,
      eventData: { provider },
    });

    return { user, appleGrant };
  }

  /**
   * Write a row down, and never let it stop what is being done.
   *
   * On the path of a deletion the action has already happened, or is about to: a row that cannot be
   * written is a row that is missing, not a deletion that is undone or left half done.
   */
  private async recordQuietly(env: Env, data: CreateAuditLogData): Promise<void> {
    try {
      await auditService.logEvent(env, data);
    } catch (error) {
      console.error('The row of the account could not be written down:', error);
    }
  }

  /**
   * End the grant at Apple, without ever claiming that it ended when it did not.
   *
   * The revocation may not block the caller: when Apple cannot be reached the way in still comes
   * off, and the grant stays open.
   */
  private async endGrantAtApple(
    env: Env,
    projectId: string,
    userId: string
  ): Promise<{ status: AppleGrant['status']; endedAt: string | null; detail: string | null }> {
    try {
      return await appleGrantService.revokeGrantAtApple(env, projectId, userId);
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'the reason is unknown';
      return {
        status: 'open',
        endedAt: null,
        detail: `The grant at Apple could not be ended: ${reason}`,
      };
    }
  }

  /**
   * Send the confirmation message again. The address is used for nothing else.
   */
  async resendConfirmation(env: Env, project: Project, user: User): Promise<void> {
    if (user.emailVerified) {
      throw new BadRequestError('This address is already confirmed');
    }
    const baseUrl = project.siteUrl || env.EMAIL_CONFIRMATION_BASE_URL;
    if (!baseUrl) {
      throw new BadRequestError('No site address is configured for this project');
    }

    const { token } = await emailConfirmationService.createConfirmationToken(
      env,
      project.id,
      user.id,
      user.email
    );
    await emailService.sendConfirmationEmail(
      env,
      user.email,
      project.name,
      `${baseUrl}/confirm-email?token=${token}`,
      project.id
    );
  }

  /**
   * End every session of the account, including the one the request came from, and tell the account about it.
   *
   * Ending one session is not this event; this is the one where every session goes.
   *
   * The account is told only when it was signed in. The notice says the devices were signed out, and an
   * account that was not signed in has no device to sign out: this is the rule the password path uses.
   * The record says what happened either way.
   */
  async endAllSessions(
    env: Env,
    project: Project,
    user: User,
    options: { actor?: 'member' | 'service' } = {}
  ): Promise<EndAllSessionsResult> {
    const actor = options.actor ?? 'member';

    const sessionsBefore = await authService.listSessions(env, project.id, user.id);
    await authService.revokeAllUserTokens(env, project.id, user.id);
    const sessionsAfter = await authService.listSessions(env, project.id, user.id);

    const signedInBefore = sessionsBefore.length;
    const signedInAfter = sessionsAfter.length;
    const ended = signedInBefore;
    // The rule of the password path: at least one live session existed and none survived.
    const notified = signedInBefore > 0 && signedInAfter === 0;

    // The row is written down, and a row that cannot be written does not undo the sign-out that
    // already happened: the sessions are gone, and the answer must not become an error because of
    // a row.
    await this.recordQuietly(env, {
      projectId: project.id,
      eventType: 'user_logout',
      eventStatus: 'success',
      userId: user.id,
      eventData: { actor, ended, signedInBefore, signedInAfter, notified },
    });

    // The account is told that every device was signed out. A notice that fails does not fail the sign-out.
    if (notified) {
      await accountEventEmailService.sendAccountEventEmail(env, {
        projectId: project.id,
        userId: user.id,
        to: user.email,
        template: 'sessions_ended',
      });
    }

    return { ended, signedInBefore, signedInAfter, notified };
  }

  /**
   * Delete the account: every session ends and the identity goes, and a record that the account existed stays
   * without the name, the address, the password or the connected identity.
   *
   * The member proves it is them with their password. The service, which acts with a token of its own,
   * goes straight to the deletion itself.
   */
  async deleteAccount(
    env: Env,
    project: Project,
    user: User,
    input: DeleteAccountInput
  ): Promise<void> {
    if (user.passwordHash) {
      if (!input.password) {
        throw new AuthenticationError('Your password is required to delete the account');
      }
      const matches = await verifyPassword(input.password, user.passwordHash);
      if (!matches) {
        throw new AuthenticationError('Your password is not correct');
      }
    }

    await this.removeAccount(env, project, user, 'member');
  }

  /**
   * The deletion itself: every session ends and the identity goes, and a record that the account existed
   * stays without the name, the address, the password or the connected identity.
   *
   * @param actor - Who asked for the deletion: the member, or the service
   */
  async removeAccount(
    env: Env,
    project: Project,
    user: User,
    actor: 'member' | 'service'
  ): Promise<void> {
    // The account is told before anything of it goes: the address is still there to tell.
    await accountEventEmailService.sendAccountEventEmail(env, {
      projectId: project.id,
      userId: user.id,
      to: user.email,
      template: 'account_deleted',
    });

    await authService.revokeAllUserTokens(env, project.id, user.id);

    // The grant at Apple ends with the account, if Apple allows it. The outcome is written down,
    // so the record says whether the grant at Apple really ended or is still open. A row that
    // cannot be written does not stop the deletion: the deletion is not left half done.
    const appleIdentity = await providerIdentityService.findForUser(env, project.id, user.id, 'apple');
    if (appleIdentity) {
      const outcome = await this.endGrantAtApple(env, project.id, user.id);
      if (outcome.status === 'ended') {
        await this.recordQuietly(env, {
          projectId: project.id,
          eventType: 'apple_grant_ended',
          eventStatus: 'success',
          userId: user.id,
          eventData: { status: outcome.status, endedAt: outcome.endedAt },
        });
      } else {
        await this.recordQuietly(env, {
          projectId: project.id,
          eventType: 'apple_grant_not_ended',
          eventStatus: 'warning',
          userId: user.id,
          eventData: { status: outcome.status, reason: outcome.detail },
        });
      }
    }

    // The identity of the account goes first: the name, the address, the password, the phone
    // and the avatar. An account that is still active must never be left half scrubbed: a failure
    // after this point leaves an account that is gone, never a live one.
    await userService.removeIdentity(env, project.userTableName, user.id);

    // Nothing of the account is left in any table of the service: the ways in, the links, the grant
    // at Apple and the address in the rows of the audit log and of the attempts go. The record that
    // the account existed stays.
    //
    // The scrub goes as one unit, and a scrub that breaks does not undo the deletion: the account
    // is already gone. The failure is written down, so it is never quiet.
    let scrubComplete = true;
    try {
      const report = await accountScrubService.scrubAccount(env, project, user);
      // A scrub that did not find the address of the account is not a scrub that was done: the
      // address may still be in a row of the service. The row is not written again here; the
      // record of the deletion says that the scrub did not complete.
      if (report.addressLeftBehind) {
        scrubComplete = false;
        console.error('The account was deleted, but its address is still in a row of the service:');
      }
    } catch (error) {
      scrubComplete = false;
      console.error('The account was deleted, but its rows were not all scrubbed:', error);
    }

    // The account is gone, and the record says so. A row that cannot be written does not turn a
    // deletion that happened into an error.
    await this.recordQuietly(env, {
      projectId: project.id,
      eventType: 'user_deleted',
      eventStatus: scrubComplete ? 'success' : 'warning',
      userId: user.id,
      eventData: scrubComplete ? { by: actor } : { by: actor, scrub: 'incomplete' },
    });
  }
}

export const accountService = new AccountService();
