import type { Env, JWTPayload } from '../types';
import { AuthenticationError } from '../utils/errors';

export async function checkAccessSession(env: Env, projectId: string, claims: JWTPayload): Promise<void> {
  if (claims.projectId !== projectId) throw new AuthenticationError('Invalid token for this project');
  if (projectId !== 'calisthenics_care') return;
  if (!Number.isSafeInteger(claims.iat) || claims.iat > Math.floor(Date.now() / 1000)) {
    throw new AuthenticationError('Invalid token timestamp');
  }
  if (!await acceptsCareSession(env, claims.sub, claims.iat)) throw new AuthenticationError('Session ended');
}

// Shared with cc-api. Never use a profile cache or a potentially stale replica for authentication.
export async function acceptsCareSession(env: Env, userId: string, issued: number): Promise<boolean> {
  if (!userId || !Number.isSafeInteger(issued)) return false;
  const db = env.DB.withSession ? env.DB.withSession('first-primary') : env.DB;
  const revoked = await db.prepare(
    'SELECT 1 FROM access_revocations WHERE project_id = ? AND user_id = ? AND revoked_through >= ?'
  ).bind('calisthenics_care', userId, issued).first();
  return !revoked;
}
