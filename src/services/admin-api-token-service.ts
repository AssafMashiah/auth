import { drizzle } from 'drizzle-orm/d1';
import { and, desc, eq, isNull } from 'drizzle-orm';
import { adminApiTokens, adminUsers } from '../db/schema';
import type { AdminApiToken, AdminUser, Env } from '../types';
import { hashToken } from '../utils/crypto';
import { AuthenticationError, NotFoundError } from '../utils/errors';
import { addSeconds, isExpired } from '../utils/helpers';
import { auditService } from './audit-service';
import { projectService } from './project-service';

/** Every token starts with this, so that a leaked one is easy to recognize and to search for. */
export const API_TOKEN_PREFIX = 'aat_';

/** The last use is written at most this often, so that a busy token does not write on every read. */
const LAST_USED_INTERVAL_MS = 5 * 60 * 1000;

/** A token as it may be shown: everything but its hash. */
export type AdminApiTokenView = Omit<AdminApiToken, 'tokenHash'>;

const VIEW = {
  id: adminApiTokens.id,
  adminUserId: adminApiTokens.adminUserId,
  name: adminApiTokens.name,
  scope: adminApiTokens.scope,
  projectId: adminApiTokens.projectId,
  expiresAt: adminApiTokens.expiresAt,
  lastUsedAt: adminApiTokens.lastUsedAt,
  revokedAt: adminApiTokens.revokedAt,
  createdAt: adminApiTokens.createdAt,
};

function generateApiToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const base64 = btoa(String.fromCharCode(...bytes));
  return API_TOKEN_PREFIX + base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * Admin API tokens: the credential of the CLI and of other tools.
 */
export class AdminApiTokenService {
  /**
   * Create a token. Its value is in this answer and nowhere else afterwards.
   */
  async create(
    env: Env,
    admin: AdminUser,
    data: { name: string; scope: 'read' | 'write'; projectId?: string; expiresInDays: number },
  ): Promise<AdminApiTokenView & { token: string }> {
    if (data.projectId && !(await projectService.getProject(env, data.projectId))) {
      throw new NotFoundError('Project not found');
    }

    const token = generateApiToken();
    const now = new Date();
    const view: AdminApiTokenView = {
      id: crypto.randomUUID(),
      adminUserId: admin.id,
      name: data.name,
      scope: data.scope,
      projectId: data.projectId ?? null,
      expiresAt: addSeconds(now, data.expiresInDays * 86400).toISOString(),
      lastUsedAt: null,
      revokedAt: null,
      createdAt: now.toISOString(),
    };
    await drizzle(env.DB).insert(adminApiTokens).values({ ...view, tokenHash: await hashToken(token) });
    await this.record(env, admin.id, 'api_token_created', view);

    return { ...view, token };
  }

  /** The tokens of one admin, or of everybody when no admin is given. */
  async list(env: Env, adminUserId?: string): Promise<AdminApiTokenView[]> {
    const query = drizzle(env.DB).select(VIEW).from(adminApiTokens);
    const rows = await query
      .where(adminUserId ? eq(adminApiTokens.adminUserId, adminUserId) : undefined)
      .orderBy(desc(adminApiTokens.createdAt))
      .all();
    return rows as AdminApiTokenView[];
  }

  /**
   * End a token at once.
   * @param ownerId - When given, only a token of this admin is found
   */
  async revoke(env: Env, id: string, actorId: string, ownerId?: string): Promise<void> {
    const db = drizzle(env.DB);
    const row = (await db.select(VIEW).from(adminApiTokens).where(eq(adminApiTokens.id, id)).get()) as
      | AdminApiTokenView
      | undefined;
    if (!row || (ownerId && row.adminUserId !== ownerId)) throw new NotFoundError('Token not found');
    if (row.revokedAt) return;

    await db
      .update(adminApiTokens)
      .set({ revokedAt: new Date().toISOString() })
      .where(and(eq(adminApiTokens.id, id), isNull(adminApiTokens.revokedAt)));
    await this.record(env, actorId, 'api_token_revoked', row);
  }

  /**
   * The token and its owner, when both are still good.
   *
   * The owner is read on every call, so that a disabled admin or a lowered role counts at once.
   * The refusal is the same for every reason.
   */
  async verify(env: Env, value: string): Promise<{ token: AdminApiTokenView; admin: AdminUser }> {
    const db = drizzle(env.DB);
    const refused = () => new AuthenticationError('The API token is not valid');

    const token = (await db
      .select(VIEW)
      .from(adminApiTokens)
      .where(eq(adminApiTokens.tokenHash, await hashToken(value)))
      .get()) as AdminApiTokenView | undefined;
    if (!token || token.revokedAt || isExpired(token.expiresAt)) throw refused();

    const admin = (await db.select().from(adminUsers).where(eq(adminUsers.id, token.adminUserId)).get()) as unknown as
      | AdminUser
      | undefined;
    if (!admin?.enabled) throw refused();

    const now = Date.now();
    if (!token.lastUsedAt || now - Date.parse(token.lastUsedAt) > LAST_USED_INTERVAL_MS) {
      await db
        .update(adminApiTokens)
        .set({ lastUsedAt: new Date(now).toISOString() })
        .where(eq(adminApiTokens.id, token.id));
    }

    return { token, admin };
  }

  private record(env: Env, adminUserId: string, action: string, token: AdminApiTokenView): Promise<void> {
    return auditService.logEvent(env, {
      eventType: 'admin_action',
      adminUserId,
      eventData: {
        action, tokenId: token.id, tokenName: token.name, scope: token.scope, tokenProjectId: token.projectId,
      },
    });
  }
}

export const adminApiTokenService = new AdminApiTokenService();
