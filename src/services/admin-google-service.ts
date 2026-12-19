import { drizzle } from 'drizzle-orm/d1';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { adminUsers } from '../db/schema';
import type { AdminUser, Env } from '../types';
import { generateOAuthState, generatePkcePair } from '../utils/oauth-security';
import { auditService } from './audit-service';
import { verifyGoogleIdToken, type GoogleClaims } from './google-service';

/**
 * Sign in to the admin manager with Google.
 *
 * This is the authorization code flow with state, nonce and PKCE. What has to survive the trip to Google
 * is kept in a cookie of this browser only, so an answer that this browser did not ask for is refused.
 *
 * Signing in never creates an admin. It only finds one that a super admin has added before.
 */

const AUTHORIZE_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';

/** The __Host- prefix keeps another site under the same domain from planting this cookie. */
export const GOOGLE_LOGIN_COOKIE = '__Host-admin_google';

export type GoogleLoginError =
  | 'google_unavailable' // not set up
  | 'google_cancelled' // the person said no at Google
  | 'google_expired' // not the answer this browser asked for, or it took too long
  | 'google_failed' // Google refused, or its token is not good
  | 'google_no_admin'; // a real Google account that is not an admin here

/** A sign-in that did not work, with the reason the login page shows. */
export class GoogleLoginRefused extends Error {
  constructor(readonly reason: GoogleLoginError) {
    super(reason);
  }
}

export function isGoogleLoginConfigured(env: Env): boolean {
  return Boolean(env.ADMIN_GOOGLE_CLIENT_ID?.trim() && env.ADMIN_GOOGLE_CLIENT_SECRET?.trim());
}

/**
 * Whether an admin may use a password.
 *
 * "off" means off even when Google is not set up. Falling back to passwords on a broken configuration
 * would open a door that somebody closed on purpose.
 */
export function isPasswordLoginAllowed(env: Env): boolean {
  return env.ADMIN_PASSWORD_LOGIN?.trim().toLowerCase() !== 'off';
}

/**
 * Whether this address may sign in with a password while passwords are off for everybody else.
 *
 * An app that calls the admin API with a password has no Google account to sign in with.
 */
export function isPasswordServiceAccount(env: Env, email: string): boolean {
  const accounts = (env.ADMIN_PASSWORD_SERVICE_ACCOUNTS ?? '').split(',').map(value => value.trim().toLowerCase());
  return accounts.filter(Boolean).includes(email.trim().toLowerCase());
}

export class AdminGoogleService {
  /** Where to send the browser, and what it has to keep until it comes back. */
  async start(env: Env, redirectUri: string): Promise<{ url: string; cookie: string }> {
    if (!isGoogleLoginConfigured(env)) throw new GoogleLoginRefused('google_unavailable');

    const state = generateOAuthState();
    const nonce = generateOAuthState();
    const { codeVerifier, codeChallenge } = await generatePkcePair();

    const url = new URL(AUTHORIZE_URL);
    url.search = new URLSearchParams({
      client_id: env.ADMIN_GOOGLE_CLIENT_ID!.trim(),
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: 'openid email profile',
      prompt: 'select_account',
      state,
      nonce,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
    }).toString();

    return { url: url.toString(), cookie: [state, nonce, codeVerifier].join('.') };
  }

  /** The admin behind the answer of Google. */
  async finish(
    env: Env,
    answer: { code?: string; state?: string; error?: string },
    cookie: string | undefined,
    redirectUri: string,
  ): Promise<AdminUser> {
    if (!isGoogleLoginConfigured(env)) throw new GoogleLoginRefused('google_unavailable');

    const [state, nonce, codeVerifier] = cookie?.split('.') ?? [];
    if (!state || !nonce || !codeVerifier || answer.state !== state) throw new GoogleLoginRefused('google_expired');
    if (answer.error === 'access_denied') throw new GoogleLoginRefused('google_cancelled');
    if (!answer.code) throw new GoogleLoginRefused('google_failed');

    const claims = await this.claims(env, answer.code, codeVerifier, nonce, redirectUri);
    return this.findAdmin(env, claims);
  }

  private async claims(
    env: Env,
    code: string,
    codeVerifier: string,
    nonce: string,
    redirectUri: string,
  ): Promise<GoogleClaims> {
    const clientId = env.ADMIN_GOOGLE_CLIENT_ID!.trim();
    try {
      const response = await fetch(TOKEN_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          code,
          client_id: clientId,
          client_secret: env.ADMIN_GOOGLE_CLIENT_SECRET!.trim(),
          redirect_uri: redirectUri,
          grant_type: 'authorization_code',
          code_verifier: codeVerifier,
        }).toString(),
      });
      const body = (await response.json()) as { id_token?: string; error?: string };
      if (!response.ok || !body.id_token) {
        throw new Error(`Google answered ${response.status} ${body.error ?? 'without an ID token'}`);
      }
      return await verifyGoogleIdToken(body.id_token, [clientId], { nonce });
    } catch (error) {
      // The reason is for the log of the service. It carries no code, token or secret.
      console.error('Admin sign-in with Google failed:', error instanceof Error ? error.message : 'unknown');
      throw new GoogleLoginRefused('google_failed');
    }
  }

  /**
   * The Google account decides once it is linked. The address is used one time, to link an admin that has
   * no Google account yet, and only when Google has verified it.
   */
  private async findAdmin(env: Env, claims: GoogleClaims): Promise<AdminUser> {
    const db = drizzle(env.DB);

    const linked = (await db.select().from(adminUsers).where(eq(adminUsers.googleSub, claims.sub)).get()) as unknown as
      | AdminUser
      | undefined;
    if (linked) {
      if (!linked.enabled) throw new GoogleLoginRefused('google_no_admin');
      return linked;
    }

    if (!claims.email || !claims.emailVerified) throw new GoogleLoginRefused('google_no_admin');
    const candidates = (await db
      .select()
      .from(adminUsers)
      .where(and(sql`lower(${adminUsers.email}) = ${claims.email}`, isNull(adminUsers.googleSub)))
      .all()) as unknown as AdminUser[];
    // Two admins whose addresses differ only in case cannot be told apart, so neither is let in.
    if (candidates.length !== 1 || !candidates[0].enabled) throw new GoogleLoginRefused('google_no_admin');

    const [admin] = candidates;
    await db
      .update(adminUsers)
      .set({ googleSub: claims.sub })
      .where(and(eq(adminUsers.id, admin.id), isNull(adminUsers.googleSub)));
    await auditService.logEvent(env, {
      eventType: 'admin_action',
      adminUserId: admin.id,
      eventData: { action: 'google_linked' },
    });
    return admin;
  }
}

export const adminGoogleService = new AdminGoogleService();
