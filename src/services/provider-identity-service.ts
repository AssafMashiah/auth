import type { Env, User } from '../types';
import { sanitizeTableName } from '../utils/helpers';
import { ConflictError } from '../utils/errors';
import { userService } from './user-service';

/**
 * Provider identities: the ways in that are not a password.
 *
 * An account may hold several of them at once (a password, Google and Apple), so the identity of
 * a provider lives in its own row instead of in three columns on the per-project user table. The
 * rows live in the shared `provider_identities` table, which carries a `project_id`, because the
 * per-project user tables have dynamic names and a migration cannot create them.
 *
 * The old per-project columns (`oauth_provider`, `oauth_provider_user_id`, `oauth_raw_user_data`)
 * stay in the table DDL for now; nothing writes or reads them any more.
 */

/** One way in that is not a password. */
export interface ProviderIdentity {
  id: string;
  projectId: string;
  userId: string;
  provider: string;
  providerUserId: string;
  rawUserData: string | null;
  email: string | null;
  emailVerified: boolean;
  linkedAt: string;
}

/** What a provider tells about itself when it links to an account. */
export interface ProviderIdentityDetails {
  /** The address the provider shared. */
  email?: string | null;
  /** Whether the provider verified that address. */
  emailVerified?: boolean;
  /** The provider's own answer, kept as it arrived. */
  rawUserData?: string | null;
}

const IDENTITY_COLUMNS = `
  id,
  project_id AS projectId,
  user_id AS userId,
  provider,
  provider_user_id AS providerUserId,
  raw_user_data AS rawUserData,
  email,
  email_verified AS emailVerified,
  linked_at AS linkedAt
`;

/** The name of a provider as a member reads it. */
function providerLabel(provider: string): string {
  return provider.charAt(0).toUpperCase() + provider.slice(1);
}

/** SQLite has no boolean: the flag comes back as 0 or 1. */
function toIdentity(row: Record<string, unknown> | null): ProviderIdentity | null {
  if (!row) return null;
  return { ...(row as unknown as ProviderIdentity), emailVerified: row.emailVerified === 1 || row.emailVerified === true };
}

/**
 * Provider Identity Service - the ways in of an account that are not a password
 */
export class ProviderIdentityService {
  /**
   * Link a provider identity to an account.
   *
   * Linking the same identity to the same account again only refreshes what the provider told us.
   * An identity that already belongs to another account in the same project is refused: it would
   * let one account take over another.
   *
   * When the account already holds this provider under a *different* provider id, the identity is
   * refused by default: two provider accounts that share an address are not proof of one person.
   * A provider whose address identifies exactly one account may pass `replaceExistingProviderId`
   * to have the old id replaced, which is what the browser redirect flow always did.
   *
   * @param env - Environment bindings
   * @param projectId - Project ID
   * @param userId - The account the identity belongs to
   * @param provider - Provider name (google, apple, ...)
   * @param providerUserId - The id the provider gives the person
   * @param details - What the provider shared
   * @param replaceExistingProviderId - Replace the account's identity of this provider when the
   *   provider id is a different one
   * @returns The linked identity
   */
  async link(
    env: Env,
    projectId: string,
    userId: string,
    provider: string,
    providerUserId: string,
    details: ProviderIdentityDetails = {},
    replaceExistingProviderId = false,
  ): Promise<ProviderIdentity> {
    const existing = await this.findByProvider(env, projectId, provider, providerUserId);
    if (existing) {
      if (existing.userId !== userId) {
        throw new ConflictError(
          `This ${providerLabel(provider)} account is already connected to another account`
        );
      }
      await env.DB.prepare(
        `UPDATE provider_identities
         SET raw_user_data = ?, email = ?, email_verified = ?
         WHERE id = ?`
      ).bind(
        details.rawUserData ?? existing.rawUserData,
        details.email ?? existing.email,
        details.emailVerified === undefined ? (existing.emailVerified ? 1 : 0) : (details.emailVerified ? 1 : 0),
        existing.id,
      ).run();
      const refreshed = await this.getById(env, existing.id);
      return refreshed ?? existing;
    }

    // The account may already hold this provider, bound to another provider id.
    const forAccount = await this.findForUser(env, projectId, userId, provider);
    if (forAccount) {
      if (!replaceExistingProviderId) {
        throw new ConflictError(
          `This account is already connected to a different ${providerLabel(provider)} account`
        );
      }
      // The provider gave the same address a new id: the person is the same and the old id goes.
      await this.remove(env, projectId, userId, provider);
    }

    await env.DB.prepare(
      `INSERT INTO provider_identities
         (project_id, user_id, provider, provider_user_id, raw_user_data, email, email_verified, linked_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)`
    ).bind(
      projectId,
      userId,
      provider,
      providerUserId,
      details.rawUserData ?? null,
      details.email ?? null,
      details.emailVerified ? 1 : 0,
    ).run();

    const linked = await this.findByProvider(env, projectId, provider, providerUserId);
    if (!linked) {
      throw new Error('Failed to link the provider identity');
    }
    return linked;
  }

  /**
   * The identity a provider id belongs to in a project.
   */
  async findByProvider(
    env: Env,
    projectId: string,
    provider: string,
    providerUserId: string,
  ): Promise<ProviderIdentity | null> {
    const row = await env.DB.prepare(
      `SELECT ${IDENTITY_COLUMNS} FROM provider_identities
       WHERE project_id = ? AND provider = ? AND provider_user_id = ?
       LIMIT 1`
    ).bind(projectId, provider, providerUserId).first();

    return toIdentity(row);
  }

  /**
   * The identity of one provider on one account.
   */
  async findForUser(
    env: Env,
    projectId: string,
    userId: string,
    provider: string,
  ): Promise<ProviderIdentity | null> {
    const row = await env.DB.prepare(
      `SELECT ${IDENTITY_COLUMNS} FROM provider_identities
       WHERE project_id = ? AND user_id = ? AND provider = ?
       LIMIT 1`
    ).bind(projectId, userId, provider).first();

    return toIdentity(row);
  }

  /**
   * The account a provider id belongs to, or null when the provider id is unknown.
   *
   * @param env - Environment bindings
   * @param projectId - Project ID
   * @param tableName - The project's user table
   * @param provider - Provider name
   * @param providerUserId - The id the provider gives the person
   */
  async findUserByProvider(
    env: Env,
    projectId: string,
    tableName: string,
    provider: string,
    providerUserId: string,
  ): Promise<User | null> {
    const identity = await this.findByProvider(env, projectId, provider, providerUserId);
    if (!identity) return null;
    return userService.getUserById(env, sanitizeTableName(tableName), identity.userId);
  }

  /**
   * Every way in of an account that is not a password.
   */
  async list(env: Env, projectId: string, userId: string): Promise<ProviderIdentity[]> {
    const result = await env.DB.prepare(
      `SELECT ${IDENTITY_COLUMNS} FROM provider_identities
       WHERE project_id = ? AND user_id = ?
       ORDER BY linked_at ASC, provider ASC`
    ).bind(projectId, userId).all();

    return ((result.results as unknown as Record<string, unknown>[]) ?? []).map(toIdentity) as ProviderIdentity[];
  }

  /**
   * The ways in of several accounts at once, for the admin lists.
   */
  async listForUsers(
    env: Env,
    projectId: string,
    userIds: string[],
  ): Promise<Map<string, ProviderIdentity[]>> {
    const byUser = new Map<string, ProviderIdentity[]>();
    if (!userIds.length) return byUser;

    const placeholders = userIds.map(() => '?').join(', ');
    const result = await env.DB.prepare(
      `SELECT ${IDENTITY_COLUMNS} FROM provider_identities
       WHERE project_id = ? AND user_id IN (${placeholders})
       ORDER BY linked_at ASC, provider ASC`
    ).bind(projectId, ...userIds).all();

    for (const identity of ((result.results as unknown as Record<string, unknown>[]) ?? []).map(toIdentity) as ProviderIdentity[]) {
      const list = byUser.get(identity.userId) ?? [];
      list.push(identity);
      byUser.set(identity.userId, list);
    }
    return byUser;
  }

  /**
   * Remove one way in from an account.
   *
   * @returns True when an identity was removed
   */
  async remove(env: Env, projectId: string, userId: string, provider: string): Promise<boolean> {
    const result = await env.DB.prepare(
      `DELETE FROM provider_identities WHERE project_id = ? AND user_id = ? AND provider = ?`
    ).bind(projectId, userId, provider).run();

    return Number((result as any)?.meta?.changes ?? 0) > 0;
  }

  /**
   * Remove every way in of an account. Used when the account is deleted.
   *
   * @returns How many identities were removed
   */
  async removeAll(env: Env, projectId: string, userId: string): Promise<number> {
    const result = await env.DB.prepare(
      `DELETE FROM provider_identities WHERE project_id = ? AND user_id = ?`
    ).bind(projectId, userId).run();

    return Number((result as any)?.meta?.changes ?? 0);
  }

  /**
   * Whether the account still has a way in once one provider is taken away.
   *
   * The password counts, and so does another provider identity. An account with neither would be
   * locked out.
   */
  async hasWayInBesides(
    env: Env,
    projectId: string,
    user: Pick<User, 'id' | 'passwordHash'>,
    provider: string,
  ): Promise<boolean> {
    if (user.passwordHash) return true;

    const row = await env.DB.prepare(
      `SELECT COUNT(*) AS count FROM provider_identities
       WHERE project_id = ? AND user_id = ? AND provider != ?`
    ).bind(projectId, user.id, provider).first();

    return Number((row as any)?.count ?? 0) > 0;
  }

  /**
   * One identity by its own id.
   */
  private async getById(env: Env, id: string): Promise<ProviderIdentity | null> {
    const row = await env.DB.prepare(
      `SELECT ${IDENTITY_COLUMNS} FROM provider_identities WHERE id = ? LIMIT 1`
    ).bind(id).first();

    return toIdentity(row);
  }
}

// Export singleton instance
export const providerIdentityService = new ProviderIdentityService();
