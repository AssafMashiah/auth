import type { Env } from '../types';
import { AuthenticationError } from '../utils/errors';

/**
 * Sign-in nonces.
 *
 * The iPhone app makes a fresh random nonce for every Sign in with Apple attempt, sends the raw
 * value next to the identity token and hands the *hash* of it to Apple. The token therefore
 * carries the hash, and the service hashes the raw value the same way to compare them.
 *
 * A nonce may be used once. The hash is kept so a replayed identity token is refused; the raw
 * value never reaches the database.
 */

/** The hash of a raw nonce: SHA-256, lowercase hex. */
export async function hashNonce(rawNonce: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(rawNonce));
  return Array.from(new Uint8Array(digest)).map(byte => byte.toString(16).padStart(2, '0')).join('');
}

export class SignInNonceService {
  /**
   * Take the nonce for this sign-in. A nonce that was already taken is a replay and is refused.
   *
   * @param env - Environment bindings
   * @param projectId - Project ID
   * @param provider - Provider name (apple, google, ...)
   * @param nonceHash - The hash of the raw nonce
   */
  async consume(env: Env, projectId: string, provider: string, nonceHash: string): Promise<void> {
    const taken = await env.DB.prepare(
      `SELECT nonce_hash FROM used_nonces WHERE nonce_hash = ? LIMIT 1`
    ).bind(nonceHash).first();

    if (taken) {
      throw new AuthenticationError('This sign-in request has already been used. Try again.');
    }

    try {
      await env.DB.prepare(
        `INSERT INTO used_nonces (nonce_hash, project_id, provider, used_at)
         VALUES (?, ?, ?, CURRENT_TIMESTAMP)`
      ).bind(nonceHash, projectId, provider).run();
    } catch {
      // Another request took the same nonce first.
      throw new AuthenticationError('This sign-in request has already been used. Try again.');
    }
  }
}

export const signInNonceService = new SignInNonceService();
