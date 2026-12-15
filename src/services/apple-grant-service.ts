import type { Env } from '../types';
import { AuthenticationError, BadRequestError } from '../utils/errors';
import { decrypt, encrypt, generateId, sha256Hex } from '../utils/crypto';
import { providerIdentityService } from './provider-identity-service';

/**
 * The grant at Apple.
 *
 * When a member authorizes an app with Apple, Apple hands the app an authorization code. The code
 * may be used once: exchanging it for a refresh token is what lets this service end the grant at
 * Apple later, when the member disconnects Apple or deletes the account.
 *
 * The service never claims a revocation that did not happen. The row keeps the truth: `ended` only
 * when Apple confirmed it, `open` when the grant at Apple is still open, and `not_configured` when
 * the service cannot end the grant at all (no Apple credential, no refresh token, or an exchange
 * that failed). The refresh token is kept encrypted and never reaches a log.
 */

const APPLE_TOKEN_URL = 'https://appleid.apple.com/auth/token';
const APPLE_REVOKE_URL = 'https://appleid.apple.com/auth/revoke';
const APPLE_AUDIENCE = 'https://appleid.apple.com';
/** The client secret is good for one hour. */
const CLIENT_SECRET_LIFETIME_SECONDS = 3600;

/** How the grant at Apple stands. */
export type AppleGrantStatus = 'none' | 'open' | 'ended' | 'not_configured';

/** What the member is told about the grant at Apple. */
export interface AppleGrant {
  status: AppleGrantStatus;
  /** When Apple confirmed the revocation. Null until then. */
  endedAt: string | null;
}

/** The same, with the reason the grant is not ended. The reason never leaves the service. */
export interface AppleGrantOutcome extends AppleGrant {
  detail: string | null;
}

const NO_CREDENTIAL_DETAIL =
  'Apple sign-in credentials are not configured, so the grant at Apple cannot be ended.';
const NO_TOKEN_DETAIL =
  'No Apple refresh token is held for this account, so the grant at Apple cannot be ended.';
const UNREADABLE_TOKEN_DETAIL =
  'The Apple refresh token of this account could not be read, so the grant at Apple cannot be ended.';
const UNSEALABLE_TOKEN_DETAIL =
  'The Apple refresh token of this account could not be kept safely, so the grant at Apple cannot be ended.';
const NO_GRANT_DETAIL =
  'No Apple grant is held for this account, so there is nothing to end at Apple.';

/** The hash of an authorization code: SHA-256, lowercase hex. */
export async function hashAuthorizationCode(code: string): Promise<string> {
  return sha256Hex(code);
}

/**
 * The Apple client id of a project.
 *
 * The value is the Services ID (the bundle id) of the app, or a JSON map of project id to
 * Services ID, for a worker that serves more than one app.
 */
export function appleClientId(env: Env, projectId?: string): string | null {
  const raw = env.APPLE_CLIENT_ID?.trim();
  if (!raw) return null;
  if (raw.startsWith('{')) {
    try {
      const map = JSON.parse(raw) as Record<string, string>;
      const value = projectId ? map[projectId] : Object.values(map)[0];
      return value?.trim() || null;
    } catch {
      return null;
    }
  }
  return raw;
}

/** Whether the service holds the credential it needs to talk to Apple. */
export function isAppleClientConfigured(env: Env, projectId?: string): boolean {
  return Boolean(
    appleClientId(env, projectId) &&
    env.APPLE_TEAM_ID?.trim() &&
    env.APPLE_KEY_ID?.trim() &&
    env.APPLE_PRIVATE_KEY?.trim(),
  );
}

function base64Url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function encodeJson(value: unknown): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(value));
}

/** The bytes of a PEM key, without the armor. */
function pemToDer(pem: string): Uint8Array {
  const body = pem
    .replace(/-----BEGIN [^-]+-----/, '')
    .replace(/-----END [^-]+-----/, '')
    .replace(/\s+/g, '');
  return Uint8Array.from(atob(body), character => character.charCodeAt(0));
}

/**
 * The raw 64-byte R‖S form a JWS carries, from the DER form a DER signature has.
 */
export function derToRawSignature(der: Uint8Array): Uint8Array {
  if (der.length < 8 || der[0] !== 0x30) throw new Error('The signature is not in the DER form');
  let offset = 2;
  if (der[1] & 0x80) offset += der[1] & 0x7f;

  const readInteger = (): Uint8Array => {
    if (der[offset] !== 0x02) throw new Error('The signature is not in the DER form');
    const length = der[offset + 1];
    if (length & 0x80) throw new Error('The signature is not in the DER form');
    const start = offset + 2;
    let value = der.slice(start, start + length);
    offset = start + length;
    // A leading zero byte keeps the number positive; it is not part of the number.
    while (value.length > 32 && value[0] === 0) value = value.slice(1);
    return value;
  };

  const r = readInteger();
  const s = readInteger();
  const raw = new Uint8Array(64);
  raw.set(r, 32 - r.length);
  raw.set(s, 64 - s.length);
  return raw;
}

/**
 * The DER form of a signature, from the raw 64-byte R‖S form a JWS carries.
 */
export function rawToDerSignature(raw: Uint8Array): Uint8Array {
  if (raw.length !== 64) throw new Error('A raw signature is 64 bytes');

  const encodeInteger = (value: Uint8Array): number[] => {
    let start = 0;
    while (start < value.length - 1 && value[start] === 0) start++;
    const trimmed = value.slice(start);
    const bytes = trimmed[0] & 0x80 ? [0, ...trimmed] : [...trimmed];
    return [0x02, bytes.length, ...bytes];
  };

  const body = [...encodeInteger(raw.slice(0, 32)), ...encodeInteger(raw.slice(32, 64))];
  return Uint8Array.from([0x30, body.length, ...body]);
}

/**
 * The raw form of a signature, whatever the runtime hands over.
 * WebCrypto answers with the raw R‖S form; a runtime that answers with DER is converted.
 */
function toRawSignature(signature: Uint8Array): Uint8Array {
  return signature.length === 64 ? signature : derToRawSignature(signature);
}

/**
 * The client secret Apple expects: an ES256 JWT signed with the .p8 key.
 *
 * The header carries the key id, the claims carry the team, the client id and an hour of life.
 * The private key never leaves the service and the secret is never logged.
 */
export async function buildAppleClientSecret(
  env: Env,
  projectId?: string,
  options: { now?: number } = {},
): Promise<string> {
  const clientId = appleClientId(env, projectId);
  const teamId = env.APPLE_TEAM_ID?.trim();
  const keyId = env.APPLE_KEY_ID?.trim();
  const privateKey = env.APPLE_PRIVATE_KEY?.trim();
  if (!clientId || !teamId || !keyId || !privateKey) {
    throw new BadRequestError('Apple sign-in credentials are not configured');
  }

  const key = await crypto.subtle.importKey(
    'pkcs8',
    pemToDer(privateKey),
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign'],
  );

  const issuedAt = Math.floor((options.now ?? Date.now()) / 1000);
  const header = { alg: 'ES256', kid: keyId, typ: 'JWT' };
  const claims = {
    iss: teamId,
    sub: clientId,
    aud: APPLE_AUDIENCE,
    iat: issuedAt,
    exp: issuedAt + CLIENT_SECRET_LIFETIME_SECONDS,
  };

  const signingInput = `${base64Url(encodeJson(header))}.${base64Url(encodeJson(claims))}`;
  const signature = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    key,
    new TextEncoder().encode(signingInput),
  );

  return `${signingInput}.${base64Url(toRawSignature(new Uint8Array(signature)))}`;
}

/**
 * Exchange an authorization code for the refresh token that lets the service end the grant later.
 *
 * The code, the refresh token and the client secret are never logged.
 */
export async function exchangeAuthorizationCode(
  env: Env,
  projectId: string,
  code: string,
): Promise<string> {
  const clientId = appleClientId(env, projectId);
  if (!clientId || !env.APPLE_PRIVATE_KEY?.trim()) {
    throw new BadRequestError('Apple sign-in credentials are not configured');
  }

  const clientSecret = await buildAppleClientSecret(env, projectId);
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    client_id: clientId,
    client_secret: clientSecret,
  });

  let response: Response;
  try {
    response = await fetch(APPLE_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });
  } catch {
    throw new BadRequestError('Apple could not be reached to exchange the authorization code');
  }

  if (!response.ok) {
    throw new BadRequestError(
      `Apple did not accept the authorization code (status ${response.status})`,
    );
  }

  let payload: { refresh_token?: string };
  try {
    payload = (await response.json()) as { refresh_token?: string };
  } catch {
    throw new BadRequestError('Apple answered the authorization code with something unreadable');
  }
  if (!payload.refresh_token) {
    throw new BadRequestError('Apple did not return a refresh token for the authorization code');
  }
  return payload.refresh_token;
}

/** Whether an authorization code was already used. */
export async function isAuthorizationCodeUsed(
  env: Env,
  projectId: string,
  code: string,
): Promise<boolean> {
  const codeHash = await hashAuthorizationCode(code);
  const row = await env.DB.prepare(
    `SELECT code_hash FROM used_authorization_codes WHERE code_hash = ? LIMIT 1`,
  ).bind(codeHash).first();
  return Boolean(row);
}

/**
 * Take an authorization code for this sign-in. A code that was already taken is refused, so a
 * captured code cannot be replayed.
 */
export async function consumeAuthorizationCode(
  env: Env,
  projectId: string,
  code: string,
): Promise<void> {
  const codeHash = await hashAuthorizationCode(code);
  const taken = await env.DB.prepare(
    `SELECT code_hash FROM used_authorization_codes WHERE code_hash = ? LIMIT 1`,
  ).bind(codeHash).first();

  if (taken) {
    throw new AuthenticationError('This authorization code has already been used. Sign in again.');
  }

  try {
    await env.DB.prepare(
      `INSERT INTO used_authorization_codes (code_hash, project_id, used_at)
       VALUES (?, ?, CURRENT_TIMESTAMP)`,
    ).bind(codeHash, projectId).run();
  } catch {
    // Another request took the same code first.
    throw new AuthenticationError('This authorization code has already been used. Sign in again.');
  }
}

/**
 * The key the refresh token is sealed with.
 *
 * It is the service's own encryption key, the same one the provider secrets are sealed with. The
 * Apple key signs the client secret; it does not keep the token, so rotating it does not orphan a
 * grant the service still has to end.
 */
async function grantKey(env: Env): Promise<string | null> {
  const key = env.ENCRYPTION_KEY?.trim();
  return key || null;
}

async function sealRefreshToken(env: Env, token: string): Promise<string | null> {
  const key = await grantKey(env);
  if (!key) return null;
  return encrypt(token, key);
}

async function unsealRefreshToken(env: Env, sealed: string): Promise<string | null> {
  const key = await grantKey(env);
  if (!key) return null;
  try {
    return await decrypt(sealed, key);
  } catch {
    return null;
  }
}

const GRANT_COLUMNS = `
  id,
  project_id AS projectId,
  user_id AS userId,
  provider_sub AS providerSub,
  refresh_token AS refreshToken,
  client_id AS clientId,
  created_at AS createdAt,
  ended_at AS endedAt,
  status,
  detail
`;

/**
 * Keep the grant of one Apple subject.
 *
 * One row per project and Apple subject: the grant follows the Apple identity, not the account
 * that happened to sign in last. A record is never moved between accounts by hand; the row is
 * written by a sign-in that proved the Apple identity, and the identity itself may only belong to
 * one account in a project.
 */
export async function recordGrant(
  env: Env,
  projectId: string,
  userId: string,
  providerSub: string,
  refreshToken: string | null,
  status: AppleGrantStatus,
  detail: string | null,
): Promise<void> {
  const clientId = appleClientId(env, projectId);
  const existing = await env.DB.prepare(
    `SELECT id, refresh_token FROM apple_grants WHERE project_id = ? AND provider_sub = ? LIMIT 1`,
  ).bind(projectId, providerSub).first();

  let sealed: string | null = null;
  let finalStatus = status;
  let finalDetail = detail;
  if (refreshToken) {
    sealed = await sealRefreshToken(env, refreshToken);
    if (!sealed) {
      // The token cannot be kept safely, so the service cannot end the grant at Apple.
      sealed = null;
      finalStatus = 'not_configured';
      finalDetail = UNSEALABLE_TOKEN_DETAIL;
    }
  }

  if (existing) {
    await env.DB.prepare(
      `UPDATE apple_grants
       SET user_id = ?, refresh_token = ?, client_id = ?, status = ?, detail = ?, ended_at = ?
       WHERE id = ?`,
    ).bind(
      userId,
      sealed ?? (existing as any).refresh_token ?? null,
      clientId,
      finalStatus,
      finalDetail,
      finalStatus === 'ended' ? new Date().toISOString() : null,
      (existing as any).id,
    ).run();
    return;
  }

  await env.DB.prepare(
    `INSERT INTO apple_grants
       (id, project_id, user_id, provider_sub, refresh_token, client_id, created_at, ended_at, status, detail)
     VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, ?, ?, ?)`,
  ).bind(
    generateId(),
    projectId,
    userId,
    providerSub,
    sealed,
    clientId,
    finalStatus === 'ended' ? new Date().toISOString() : null,
    finalStatus,
    finalDetail,
  ).run();
}

async function updateGrant(
  env: Env,
  id: string,
  values: { status: AppleGrantStatus; detail: string | null; endedAt: string | null },
): Promise<void> {
  await env.DB.prepare(
    `UPDATE apple_grants SET status = ?, detail = ?, ended_at = ? WHERE id = ?`,
  ).bind(values.status, values.detail, values.endedAt, id).run();
}

/**
 * The grant row of an account, if it holds one.
 *
 * The grant belongs to the Apple identity, so that identity is asked first: an account can hold more
 * than one grant row over time, and the identity that is connected now is the one that counts. When no
 * Apple identity is connected, the last grant the account held is still the truth about the grant at
 * Apple, and a row that is still open is named before one that already ended.
 */
async function findGrant(env: Env, projectId: string, userId: string): Promise<any | null> {
  const identity = await providerIdentityService.findForUser(env, projectId, userId, 'apple');
  if (identity) {
    const byIdentity = await env.DB.prepare(
      `SELECT ${GRANT_COLUMNS} FROM apple_grants WHERE project_id = ? AND provider_sub = ? LIMIT 1`,
    ).bind(projectId, identity.providerUserId).first();
    if (byIdentity) return byIdentity;
  }

  return env.DB.prepare(
    `SELECT ${GRANT_COLUMNS} FROM apple_grants
     WHERE project_id = ? AND user_id = ?
     ORDER BY (status = 'ended') ASC, created_at DESC
     LIMIT 1`,
  ).bind(projectId, userId).first();
}

/**
 * End the grant at Apple for an account.
 *
 * Apple is asked to revoke the refresh token the service holds. Only an answer from Apple ends
 * the grant: anything else leaves the grant open and says so. A failure never blocks the caller.
 */
export async function revokeGrantAtApple(
  env: Env,
  projectId: string,
  userId: string,
): Promise<AppleGrantOutcome> {
  const row = await findGrant(env, projectId, userId);
  if (!row) {
    const identity = await providerIdentityService.findForUser(env, projectId, userId, 'apple');
    if (!identity) return { status: 'none', endedAt: null, detail: null };
    return { status: 'not_configured', endedAt: null, detail: NO_GRANT_DETAIL };
  }

  if (row.status === 'ended') {
    return { status: 'ended', endedAt: row.endedAt ?? null, detail: null };
  }

  const clientId = appleClientId(env, projectId);
  if (!clientId || !isAppleClientConfigured(env, projectId)) {
    await updateGrant(env, row.id, { status: 'not_configured', detail: NO_CREDENTIAL_DETAIL, endedAt: null });
    return { status: 'not_configured', endedAt: null, detail: NO_CREDENTIAL_DETAIL };
  }

  let token: string | null = null;
  if (row.refreshToken) {
    token = await unsealRefreshToken(env, row.refreshToken);
    if (!token) {
      await updateGrant(env, row.id, { status: 'not_configured', detail: UNREADABLE_TOKEN_DETAIL, endedAt: null });
      return { status: 'not_configured', endedAt: null, detail: UNREADABLE_TOKEN_DETAIL };
    }
  }
  if (!token) {
    await updateGrant(env, row.id, { status: 'not_configured', detail: NO_TOKEN_DETAIL, endedAt: null });
    return { status: 'not_configured', endedAt: null, detail: NO_TOKEN_DETAIL };
  }

  const clientSecret = await buildAppleClientSecret(env, projectId);
  const body = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    token,
  });

  try {
    const response = await fetch(APPLE_REVOKE_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });
    if (!response.ok) {
      const detail = `Apple did not confirm the revocation (status ${response.status}), so the grant at Apple is still open.`;
      await updateGrant(env, row.id, { status: 'open', detail, endedAt: null });
      return { status: 'open', endedAt: null, detail };
    }
  } catch {
    const detail = 'Apple could not be reached, so the grant at Apple is still open.';
    await updateGrant(env, row.id, { status: 'open', detail, endedAt: null });
    return { status: 'open', endedAt: null, detail };
  }

  const endedAt = new Date().toISOString();
  await updateGrant(env, row.id, { status: 'ended', detail: null, endedAt });
  return { status: 'ended', endedAt, detail: null };
}

/**
 * How the grant at Apple stands for an account.
 *
 * `none` when the account holds no Apple way in and the service holds no grant. `not_configured`
 * when an Apple identity is connected but the service cannot end a grant at Apple. `open` when a
 * grant at Apple exists and has not been ended, and `ended` when Apple confirmed the revocation.
 */
export async function appleGrantStatus(
  env: Env,
  projectId: string,
  userId: string,
): Promise<AppleGrant> {
  const row = await findGrant(env, projectId, userId);
  if (row) {
    const status = (row.status as AppleGrantStatus) ?? 'open';
    return { status, endedAt: status === 'ended' ? (row.endedAt ?? null) : null };
  }

  const identity = await providerIdentityService.findForUser(env, projectId, userId, 'apple');
  if (!identity) return { status: 'none', endedAt: null };
  return { status: 'not_configured', endedAt: null };
}

/**
 * Apple Grant Service - the grant at Apple, and the codes that may be used once
 */
export class AppleGrantService {
  /** Whether the service holds the credential it needs to talk to Apple. */
  isConfigured(env: Env, projectId?: string): boolean {
    return isAppleClientConfigured(env, projectId);
  }

  /** Whether an authorization code was already used. */
  isAuthorizationCodeUsed(env: Env, projectId: string, code: string): Promise<boolean> {
    return isAuthorizationCodeUsed(env, projectId, code);
  }

  /** Take an authorization code for this sign-in. */
  consumeAuthorizationCode(env: Env, projectId: string, code: string): Promise<void> {
    return consumeAuthorizationCode(env, projectId, code);
  }

  /** Exchange an authorization code for the Apple refresh token. */
  exchangeAuthorizationCode(env: Env, projectId: string, code: string): Promise<string> {
    return exchangeAuthorizationCode(env, projectId, code);
  }

  /** Keep the grant of one Apple subject. */
  recordGrant(
    env: Env,
    projectId: string,
    userId: string,
    providerSub: string,
    refreshToken: string | null,
    status: AppleGrantStatus,
    detail: string | null,
  ): Promise<void> {
    return recordGrant(env, projectId, userId, providerSub, refreshToken, status, detail);
  }

  /** End the grant at Apple for an account, if Apple confirms it. */
  revokeGrantAtApple(env: Env, projectId: string, userId: string): Promise<AppleGrantOutcome> {
    return revokeGrantAtApple(env, projectId, userId);
  }

  /** How the grant at Apple stands for an account. */
  appleGrantStatus(env: Env, projectId: string, userId: string): Promise<AppleGrant> {
    return appleGrantStatus(env, projectId, userId);
  }
}

export const appleGrantService = new AppleGrantService();
