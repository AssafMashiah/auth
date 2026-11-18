import type { Env, Project, User } from '../types';
import { accountService } from './account-service';
import { projectService } from './project-service';
import { userService } from './user-service';
import { providerIdentityService } from './provider-identity-service';
import { hashNonce, signInNonceService } from './sign-in-nonce-service';
import { appleGrantService } from './apple-grant-service';
import { jwtService } from './jwt-service';
import { authService } from './auth-service';
import { AuthenticationError, BadRequestError, NotFoundError } from '../utils/errors';

/**
 * Native Sign in with Apple.
 *
 * The iPhone app receives an identity token (a JWT signed by Apple) and posts
 * it here. The token is verified against Apple's published keys, its audience
 * must be one of the project's bundle ids (`APPLE_AUDIENCES`), its nonce must
 * be the hash of the nonce the app made for this attempt, and the Apple `sub`
 * maps to one account.
 *
 * An account may hold several ways in at once, so an Apple identity joins the
 * account that carries the same verified address, whatever else that account
 * already has. A first sign-in with an address that has no account opens one.
 */

const APPLE_ISSUER = 'https://appleid.apple.com';
const APPLE_KEYS_URL = 'https://appleid.apple.com/auth/keys';

export interface AppleClaims {
  sub: string;
  email: string | null;
  emailVerified: boolean;
}

interface Jwk { kid: string; kty: string; alg?: string; n: string; e: string }

function base64UrlDecode(value: string): Uint8Array {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(value.length / 4) * 4, '=');
  const binary = atob(padded);
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

function decodeJson(part: string): any {
  try {
    return JSON.parse(new TextDecoder().decode(base64UrlDecode(part)));
  } catch {
    throw new AuthenticationError('Apple identity token is malformed');
  }
}

/** Bundle ids allowed as the token audience for a project. */
export function appleAudiences(env: Env, projectId: string): string[] {
  if (!env.APPLE_AUDIENCES) return [];
  try {
    const map = JSON.parse(env.APPLE_AUDIENCES) as Record<string, string[] | string>;
    const value = map[projectId];
    return Array.isArray(value) ? value : value ? [value] : [];
  } catch {
    return [];
  }
}

export async function verifyAppleIdentityToken(
  token: string,
  audiences: string[],
  rawNonce: string,
  options: { now?: number; fetchKeys?: () => Promise<{ keys: Jwk[] }> } = {},
): Promise<AppleClaims> {
  const parts = token.split('.');
  if (parts.length !== 3) throw new AuthenticationError('Apple identity token is malformed');
  const header = decodeJson(parts[0]);
  const payload = decodeJson(parts[1]);
  if (header.alg !== 'RS256' || !header.kid) throw new AuthenticationError('Apple identity token is malformed');

  const fetchKeys = options.fetchKeys ?? (async () => {
    const res = await fetch(APPLE_KEYS_URL);
    if (!res.ok) throw new BadRequestError('Apple keys are unavailable');
    return (await res.json()) as { keys: Jwk[] };
  });
  const jwk = (await fetchKeys()).keys.find((k) => k.kid === header.kid);
  if (!jwk) throw new AuthenticationError('Apple identity token is not signed by Apple');

  const key = await crypto.subtle.importKey(
    'jwk',
    { kty: 'RSA', n: jwk.n, e: jwk.e, alg: 'RS256', ext: true },
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['verify'],
  );
  const valid = await crypto.subtle.verify(
    'RSASSA-PKCS1-v1_5',
    key,
    base64UrlDecode(parts[2]),
    new TextEncoder().encode(`${parts[0]}.${parts[1]}`),
  );
  if (!valid) throw new AuthenticationError('Apple identity token is not signed by Apple');

  const now = Math.floor((options.now ?? Date.now()) / 1000);
  if (payload.iss !== APPLE_ISSUER) throw new AuthenticationError('Apple identity token has the wrong issuer');
  const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!aud.some((a: string) => audiences.includes(a))) {
    throw new AuthenticationError('Apple identity token is for another app');
  }
  if (typeof payload.exp !== 'number' || payload.exp < now) throw new AuthenticationError('Apple identity token has expired');
  if (typeof payload.sub !== 'string' || !payload.sub) throw new AuthenticationError('Apple identity token has no subject');

  // The app made a nonce for this attempt and handed its hash to Apple. The token must carry
  // that hash, so a token that was taken elsewhere does not pass.
  if (!rawNonce) throw new AuthenticationError('This sign-in request has no nonce');
  const expectedNonce = await hashNonce(rawNonce);
  if (typeof payload.nonce !== 'string' || payload.nonce !== expectedNonce) {
    throw new AuthenticationError('Apple identity token does not match the nonce of this request');
  }

  const emailVerified = payload.email_verified === true || payload.email_verified === 'true';
  return { sub: payload.sub, email: typeof payload.email === 'string' ? payload.email.toLowerCase() : null, emailVerified };
}

export class AppleService {
  async signIn(
    env: Env,
    projectId: string,
    data: {
      identityToken: string;
      /** The raw nonce the app made for this attempt. */
      nonce: string;
      /**
       * The authorization code Apple hands the app on the first authorization. It may be used
       * once, and it is what lets the service end the grant at Apple later.
       */
      authorizationCode?: string;
      fullName?: { givenName?: string | null; familyName?: string | null } | null;
    },
    options: { now?: number; fetchKeys?: () => Promise<{ keys: Jwk[] }>; deviceName?: string } = {},
  ): Promise<{ user: any; accessToken: string; refreshToken: string; accountCreated: boolean }> {
    const project = await projectService.getProject(env, projectId);
    if (!project) throw new NotFoundError('Project not found');
    const claims = await this.verify(env, project, data, options);

    const table = project.userTableName;
    let accountCreated = false;

    // The Apple id already linked to an account signs straight in, whatever the token carries.
    let user = await providerIdentityService.findUserByProvider(env, projectId, table, 'apple', claims.sub);
    if (!user) {
      if (!claims.email || !claims.emailVerified) {
        throw new AuthenticationError('Apple did not share a verified email address');
      }
      const existing = await userService.getUserByEmail(env, table, claims.email);
      if (existing) {
        // The address belongs to an account that never confirmed it, so anyone may have registered
        // it. Nothing is linked and nothing is taken away; the member signs in with their password.
        if (!existing.emailVerified) {
          throw new AuthenticationError(
            'This address is not confirmed yet. Sign in with your password, confirm your address, then connect Apple from your account screen.'
          );
        }
        // An account that is not active must not collect a new way in.
        if (existing.status !== 'active') throw new AuthenticationError('Account is not active');
        // The Apple identity joins the account, whatever else that account already has. A second
        // Apple account with the same address is refused rather than swapped in: one address is
        // not proof of one person, and a record must never move between accounts.
        await providerIdentityService.link(env, projectId, existing.id, 'apple', claims.sub, {
          email: claims.email,
          emailVerified: claims.emailVerified,
        });
        user = await userService.updateUser(env, table, existing.id, { emailVerified: true } as any);
      } else {
        const displayName = [data.fullName?.givenName, data.fullName?.familyName].filter(Boolean).join(' ').trim();
        const created = await userService.createUser(env, table, {
          email: claims.email,
          password: '',
          displayName: displayName || undefined,
        } as any);
        await providerIdentityService.link(env, projectId, created.id, 'apple', claims.sub, {
          email: claims.email,
          emailVerified: true,
        });
        user = await userService.updateUser(env, table, created.id, { emailVerified: true } as any);
        accountCreated = true;
      }
    }
    if (user.status !== 'active') throw new AuthenticationError('Account is not active');

    // The authorization code may be used once, and it is what lets the service end the grant at
    // Apple later. It is only taken once the account behind the Apple identity is known.
    if (data.authorizationCode) {
      await appleGrantService.consumeAuthorizationCode(env, projectId, data.authorizationCode);
      await this.keepGrant(env, projectId, user.id, claims.sub, data.authorizationCode);
    }

    await userService.updateLastLogin(env, table, user.id);
    const accessToken = await jwtService.generateAccessToken(project, user.id, user.email);
    const refreshToken = await authService.issueRefreshToken(env, projectId, user.id, options.deviceName);
    return { user, accessToken, refreshToken, accountCreated };
  }

  /**
   * Connect an Apple ID to the account that is signed in.
   *
   * The token is verified exactly as for a sign-in. The Apple address may differ from the
   * account's (a hidden relay address, say): the member is signed in and Apple proved the Apple ID.
   * No session is made, no account is opened and the account's address stays as it is.
   */
  async link(
    env: Env,
    project: Project,
    user: User,
    data: {
      identityToken: string;
      nonce: string;
      authorizationCode?: string;
    },
    options: { now?: number; fetchKeys?: () => Promise<{ keys: Jwk[] }> } = {},
  ): Promise<{ alreadyConnected: boolean }> {
    const claims = await this.verify(env, project, data, options);
    // A code that was already used is refused before anything is connected.
    if (data.authorizationCode && await appleGrantService.isAuthorizationCodeUsed(env, project.id, data.authorizationCode)) {
      throw new AuthenticationError('This authorization code has already been used. Sign in again.');
    }

    const result = await accountService.connectProvider(env, project, user, 'apple', claims.sub, {
      email: claims.email,
      emailVerified: claims.emailVerified,
    });

    // The same grant as a sign-in keeps: the code may be used once.
    if (data.authorizationCode) {
      await appleGrantService.consumeAuthorizationCode(env, project.id, data.authorizationCode);
      await this.keepGrant(env, project.id, user.id, claims.sub, data.authorizationCode);
    }
    return result;
  }

  /**
   * Verify an identity token for the project and take its nonce, which may be used once.
   */
  private async verify(
    env: Env,
    project: Project,
    data: { identityToken: string; nonce: string },
    options: { now?: number; fetchKeys?: () => Promise<{ keys: Jwk[] }> },
  ): Promise<AppleClaims> {
    if (!project.enabled) throw new AuthenticationError('Project is disabled');

    const audiences = appleAudiences(env, project.id);
    if (!audiences.length) throw new BadRequestError('Sign in with Apple is not configured for this project');
    const claims = await verifyAppleIdentityToken(data.identityToken, audiences, data.nonce, options);

    // The nonce may be used once, so a token that is replayed is refused.
    await signInNonceService.consume(env, project.id, 'apple', await hashNonce(data.nonce));
    return claims;
  }

  /**
   * Keep the grant at Apple for the account that signed in.
   *
   * A grant the service cannot end is still a grant: the row says so instead of claiming that
   * something was revoked. The member is signed in either way: Apple already granted the sign-in.
   */
  private async keepGrant(
    env: Env,
    projectId: string,
    userId: string,
    providerSub: string,
    code: string,
  ): Promise<void> {
    if (!appleGrantService.isConfigured(env, projectId)) {
      await appleGrantService.recordGrant(
        env, projectId, userId, providerSub, null, 'not_configured',
        'Apple sign-in credentials are not configured, so the grant at Apple cannot be ended.',
      );
      return;
    }

    try {
      const refreshToken = await appleGrantService.exchangeAuthorizationCode(env, projectId, code);
      await appleGrantService.recordGrant(env, projectId, userId, providerSub, refreshToken, 'open', null);
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'the reason is unknown';
      await appleGrantService.recordGrant(
        env, projectId, userId, providerSub, null, 'not_configured',
        `Apple did not exchange the authorization code: ${reason}`,
      );
    }
  }
}

export const appleService = new AppleService();
