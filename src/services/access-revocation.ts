import type { Env, JWTPayload } from '../types';
import { AuthenticationError } from '../utils/errors';

export async function checkAccessSession(env: Env, projectId: string, claims: JWTPayload): Promise<void> {
  if (claims.projectId !== projectId) throw new AuthenticationError('Invalid token for this project');
  if (projectId !== 'calisthenics_care') return;
  if (!Number.isSafeInteger(claims.iat) || claims.iat > Math.floor(Date.now() / 1000)) {
    throw new AuthenticationError('Invalid token timestamp');
  }
  const revoked = await env.DB.prepare(
    'SELECT 1 FROM access_revocations WHERE project_id = ? AND user_id = ? AND revoked_through >= ?'
  ).bind(projectId, claims.sub, claims.iat).first();
  if (revoked) throw new AuthenticationError('Session ended');
}
