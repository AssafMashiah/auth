import type { Env } from '../types';
import { projectService } from './project-service';
import { userService } from './user-service';
import { providerIdentityService } from './provider-identity-service';
import { jwtService } from './jwt-service';
import { authService } from './auth-service';
import { AuthenticationError, BadRequestError, NotFoundError } from '../utils/errors';
import { drizzle } from 'drizzle-orm/d1';
import { and, eq } from 'drizzle-orm';
import { projectOAuthProviders } from '../db/schema';

/**
 * Sign in with Google from a client that already holds Google's ID token.
 *
 * The web app gets the token from Google Identity Services in the page, and
 * the iPhone app from Google's OAuth flow in the system browser. Either posts
 * it here. The token is verified against Google's published keys, its
 * audience must be one of the project's OAuth client ids (`GOOGLE_AUDIENCES`),
 * and the Google `sub` maps to one account through the provider identity
 * table. A first sign-in with an address that already has an account joins
 * that account, because Google has verified the address.
 *
 * This exists beside the redirect flow because that flow keeps its state in a
 * cookie on this service's domain, which a browser does not send from a
 * client on another site.
 */

const GOOGLE_ISSUERS = ['https://accounts.google.com', 'accounts.google.com'];
const GOOGLE_KEYS_URL = 'https://www.googleapis.com/oauth2/v3/certs';

export interface GoogleClaims {
  sub: string;
  email: string | null;
  emailVerified: boolean;
  name: string | null;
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
    throw new AuthenticationError('Google ID token is malformed');
  }
}

/** OAuth client ids allowed as the token audience for a project. */
export function googleAudiences(env: Env, projectId: string): string[] {
  if (!env.GOOGLE_AUDIENCES) return [];
  try {
    const map = JSON.parse(env.GOOGLE_AUDIENCES) as Record<string, string[] | string>;
    const value = map[projectId];
    return Array.isArray(value) ? value : value ? [value] : [];
  } catch {
    return [];
  }
}

/**
 * Every client id a project accepts: `GOOGLE_AUDIENCES`, plus the client id of
 * the project's enabled Google provider from the admin, plus any ids listed
 * as `audiences` in that provider's additional config (an iOS client, say).
 */
/** The project's Google provider as configured in the admin, or null. */
export const googleProviderStore = {
  async read(env: Env, projectId: string): Promise<{ clientId: string; enabled: boolean | null; additionalConfig: string | null } | null> {
    const row = await drizzle(env.DB)
      .select({ clientId: projectOAuthProviders.clientId, enabled: projectOAuthProviders.enabled, additionalConfig: projectOAuthProviders.additionalConfig })
      .from(projectOAuthProviders)
      .where(and(eq(projectOAuthProviders.projectId, projectId), eq(projectOAuthProviders.providerName, 'google')))
      .get();
    return row ?? null;
  },
};

export async function projectGoogleAudiences(env: Env, projectId: string): Promise<string[]> {
  const ids = new Set(googleAudiences(env, projectId));
  let provider: Awaited<ReturnType<typeof googleProviderStore.read>> = null;
  try {
    provider = await googleProviderStore.read(env, projectId);
  } catch {
    // No provider table or no database: the env list alone.
  }
  if (provider && provider.enabled !== false) {
    if (provider.clientId) ids.add(provider.clientId);
    try {
      const extra = provider.additionalConfig ? JSON.parse(provider.additionalConfig) : null;
      if (Array.isArray(extra?.audiences)) for (const a of extra.audiences) if (typeof a === 'string' && a) ids.add(a);
    } catch {
      // A malformed config adds nothing.
    }
  }
  return [...ids];
}

export async function verifyGoogleIdToken(
  token: string,
  audiences: string[],
  options: { now?: number; fetchKeys?: () => Promise<{ keys: Jwk[] }>; nonce?: string } = {},
): Promise<GoogleClaims> {
  const parts = token.split('.');
  if (parts.length !== 3) throw new AuthenticationError('Google ID token is malformed');
  const header = decodeJson(parts[0]);
  const payload = decodeJson(parts[1]);
  if (header.alg !== 'RS256' || !header.kid) throw new AuthenticationError('Google ID token is malformed');

  const fetchKeys = options.fetchKeys ?? (async () => {
    const res = await fetch(GOOGLE_KEYS_URL);
    if (!res.ok) throw new BadRequestError('Google keys are unavailable');
    return (await res.json()) as { keys: Jwk[] };
  });
  const jwk = (await fetchKeys()).keys.find((k) => k.kid === header.kid);
  if (!jwk) throw new AuthenticationError('Google ID token is not signed by Google');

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
  if (!valid) throw new AuthenticationError('Google ID token is not signed by Google');

  const now = Math.floor((options.now ?? Date.now()) / 1000);
  if (!GOOGLE_ISSUERS.includes(payload.iss)) throw new AuthenticationError('Google ID token has the wrong issuer');
  const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!aud.some((a: string) => audiences.includes(a))) {
    throw new AuthenticationError('Google ID token is for another app');
  }
  if (typeof payload.exp !== 'number' || payload.exp < now) throw new AuthenticationError('Google ID token has expired');
  if (options.nonce !== undefined && payload.nonce !== options.nonce) {
    throw new AuthenticationError('Google ID token is for another sign-in');
  }
  if (typeof payload.sub !== 'string' || !payload.sub) throw new AuthenticationError('Google ID token has no subject');

  const emailVerified = payload.email_verified === true || payload.email_verified === 'true';
  return {
    sub: payload.sub,
    email: typeof payload.email === 'string' ? payload.email.toLowerCase() : null,
    emailVerified,
    name: typeof payload.name === 'string' && payload.name.trim() ? payload.name.trim().slice(0, 200) : null,
  };
}

export class GoogleService {
  async signIn(
    env: Env,
    projectId: string,
    data: { idToken: string },
    options: { now?: number; fetchKeys?: () => Promise<{ keys: Jwk[] }>; audiences?: string[]; deviceName?: string } = {},
  ): Promise<{ user: any; accessToken: string; refreshToken: string; accountCreated: boolean }> {
    const project = await projectService.getProject(env, projectId);
    if (!project) throw new NotFoundError('Project not found');
    if (!project.enabled) throw new AuthenticationError('Project is disabled');

    const audiences = options.audiences ?? (await projectGoogleAudiences(env, projectId));
    if (!audiences.length) throw new BadRequestError('Sign in with Google is not configured for this project');
    const claims = await verifyGoogleIdToken(data.idToken, audiences, options);

    const table = project.userTableName;
    let accountCreated = false;
    let user = await providerIdentityService.findUserByProvider(env, projectId, table, 'google', claims.sub);
    if (!user) {
      if (!claims.email || !claims.emailVerified) {
        throw new AuthenticationError('Google did not share a verified email address');
      }
      const existing = await userService.getUserByEmail(env, table, claims.email);
      if (existing) {
        // The address belongs to an account that never confirmed it, so anyone may have registered
        // it. Nothing is linked, as for Apple; the member signs in with their password.
        if (!existing.emailVerified) {
          throw new AuthenticationError(
            'This address is not confirmed yet. Sign in with your password, confirm your address, then connect Google from your account screen.'
          );
        }
        // An account that is not active must not collect a new way in.
        if (existing.status !== 'active') throw new AuthenticationError('Account is not active');
        // The Google identity joins the account, whatever else that account already has. The
        // password and the other way in stay as they are. A Google account that was deleted and
        // made again keeps the same address and gets a new id, so the old id is replaced.
        await providerIdentityService.link(env, projectId, existing.id, 'google', claims.sub, {
          email: claims.email,
          emailVerified: claims.emailVerified,
        }, true);
        user = await userService.updateUser(env, table, existing.id, { emailVerified: true } as any);
      } else {
        const created = await userService.createUser(env, table, {
          email: claims.email,
          password: '',
          displayName: claims.name ?? undefined,
        } as any);
        await providerIdentityService.link(env, projectId, created.id, 'google', claims.sub, {
          email: claims.email,
          emailVerified: claims.emailVerified,
        });
        user = await userService.updateUser(env, table, created.id, { emailVerified: true } as any);
        accountCreated = true;
      }
    }
    if (user.status !== 'active') throw new AuthenticationError('Account is not active');

    await userService.updateLastLogin(env, table, user.id);
    const accessToken = await jwtService.generateAccessToken(project, user.id, user.email);
    const refreshToken = await authService.issueRefreshToken(env, projectId, user.id, options.deviceName);
    return { user, accessToken, refreshToken, accountCreated };
  }
}

export const googleService = new GoogleService();
