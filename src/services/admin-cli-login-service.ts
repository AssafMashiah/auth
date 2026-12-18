import { drizzle } from 'drizzle-orm/d1';
import { eq, lte } from 'drizzle-orm';
import { adminCliCodes, adminUsers } from '../db/schema';
import type { AdminUser, Env } from '../types';
import { hashToken } from '../utils/crypto';
import { AuthenticationError, NotFoundError } from '../utils/errors';
import { addSeconds, isExpired } from '../utils/helpers';
import { generateOAuthState, pkceChallenge } from '../utils/oauth-security';
import { adminApiTokenService, type AdminApiTokenView } from './admin-api-token-service';
import { projectService } from './project-service';

/** How long the CLI has to trade its code. Long enough to copy one by hand to another machine. */
const CODE_SECONDS = 5 * 60;

export interface CliTokenRequest {
  name: string;
  scope: 'read' | 'write';
  projectId?: string;
  expiresInDays: number;
  /** The SHA-256 of a secret that only the CLI has, as in PKCE. */
  challenge: string;
}

/**
 * Sign the CLI in without it ever seeing a password or a session.
 *
 * The browser carries a code and not the token, because a code in the address bar or on the screen is
 * worth nothing without the secret that the CLI kept for itself.
 */
export class AdminCliLoginService {
  /** The admin said yes in the browser. The token is made later, when the CLI comes for it. */
  async approve(env: Env, admin: AdminUser, request: CliTokenRequest): Promise<{ code: string }> {
    if (request.projectId && !(await projectService.getProject(env, request.projectId))) {
      throw new NotFoundError('Project not found');
    }
    const db = drizzle(env.DB);
    const now = new Date();
    await db.delete(adminCliCodes).where(lte(adminCliCodes.expiresAt, now.toISOString()));

    const code = generateOAuthState();
    await db.insert(adminCliCodes).values({
      codeHash: await hashToken(code),
      adminUserId: admin.id,
      challenge: request.challenge,
      name: request.name,
      scope: request.scope,
      projectId: request.projectId ?? null,
      expiresInDays: request.expiresInDays,
      expiresAt: addSeconds(now, CODE_SECONDS).toISOString(),
    });
    return { code };
  }

  /** Trade a code for a token. A code ends with the first try, right or wrong. */
  async redeem(env: Env, code: string, verifier: string): Promise<AdminApiTokenView & { token: string }> {
    const refused = () => new AuthenticationError('The code is not valid or has expired. Sign in again.');
    const db = drizzle(env.DB);
    const codeHash = await hashToken(code);

    const row = await db.select().from(adminCliCodes).where(eq(adminCliCodes.codeHash, codeHash)).get();
    if (!row) throw refused();
    // Of two calls with the same code, only the one that removes the row goes on.
    const removed = await env.DB.prepare('DELETE FROM admin_cli_codes WHERE code_hash = ?').bind(codeHash).run();
    if ((removed.meta?.changes ?? 0) !== 1) throw refused();
    if (isExpired(row.expiresAt) || row.challenge !== (await pkceChallenge(verifier))) throw refused();

    const admin = (await db.select().from(adminUsers).where(eq(adminUsers.id, row.adminUserId)).get()) as unknown as
      | AdminUser
      | undefined;
    if (!admin?.enabled) throw refused();

    return adminApiTokenService.create(env, admin, {
      name: row.name,
      scope: row.scope,
      projectId: row.projectId ?? undefined,
      expiresInDays: row.expiresInDays,
    });
  }
}

export const adminCliLoginService = new AdminCliLoginService();
