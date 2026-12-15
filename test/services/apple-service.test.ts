import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import { verifyAppleIdentityToken, appleAudiences, AppleService } from '../../src/services/apple-service';
import { projectService } from '../../src/services/project-service';
import { userService } from '../../src/services/user-service';
import { providerIdentityService } from '../../src/services/provider-identity-service';
import { signInNonceService } from '../../src/services/sign-in-nonce-service';
import { appleGrantService } from '../../src/services/apple-grant-service';
import { jwtService } from '../../src/services/jwt-service';
import { authService } from '../../src/services/auth-service';
import { AuthenticationError } from '../../src/utils/errors';
import type { Env } from '../../src/types';

const BUNDLE = 'app.sharpthought.journal';
const RAW_NONCE = 'a-raw-nonce-for-this-attempt';
let keyPair: CryptoKeyPair;
let jwk: JsonWebKey & { kid: string };
const NOW = Date.parse('2026-10-06T12:00:00Z');

const b64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const enc = (obj: object) => b64url(new TextEncoder().encode(JSON.stringify(obj)));

async function sign(payload: Record<string, unknown>, key = keyPair.privateKey, kid = 'test-key') {
  const head = enc({ alg: 'RS256', kid });
  const body = enc(payload);
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(`${head}.${body}`));
  return `${head}.${body}.${b64url(new Uint8Array(sig))}`;
}

/** The hash the app hands to Apple; the token carries it. */
async function sha256Hex(value: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest)).map(byte => byte.toString(16).padStart(2, '0')).join('');
}

const claims = (over: Record<string, unknown> = {}) => ({
  iss: 'https://appleid.apple.com',
  aud: BUNDLE,
  sub: 'apple-sub-1',
  email: 'Member@Example.com',
  email_verified: 'true',
  exp: NOW / 1000 + 600,
  ...over,
});
const options = () => ({ now: NOW, fetchKeys: async () => ({ keys: [jwk as any] }) });

beforeAll(async () => {
  keyPair = (await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true,
    ['sign', 'verify'],
  )) as CryptoKeyPair;
  jwk = { ...(await crypto.subtle.exportKey('jwk', keyPair.publicKey)), kid: 'test-key' } as any;
});

describe('verifyAppleIdentityToken', () => {
  it('accepts a token Apple signed for this app', async () => {
    const token = await sign(claims({ nonce: await sha256Hex(RAW_NONCE) }));
    const result = await verifyAppleIdentityToken(token, [BUNDLE], RAW_NONCE, options());
    expect(result).toEqual({ sub: 'apple-sub-1', email: 'member@example.com', emailVerified: true });
  });

  it('refuses a token with no nonce', async () => {
    const token = await sign(claims());
    await expect(verifyAppleIdentityToken(token, [BUNDLE], RAW_NONCE, options())).rejects.toThrow(/nonce/);
  });

  it('refuses a token whose nonce is another one', async () => {
    const token = await sign(claims({ nonce: await sha256Hex('another-nonce-value-0000') }));
    await expect(verifyAppleIdentityToken(token, [BUNDLE], RAW_NONCE, options())).rejects.toThrow(/nonce/);
  });

  it('refuses a request that carries no nonce', async () => {
    const token = await sign(claims({ nonce: await sha256Hex(RAW_NONCE) }));
    await expect(verifyAppleIdentityToken(token, [BUNDLE], '', options())).rejects.toThrow(/nonce/);
  });

  it('rejects another app, another issuer, an expired token and a forged signature', async () => {
    const nonce = await sha256Hex(RAW_NONCE);
    await expect(verifyAppleIdentityToken(await sign(claims({ aud: 'other.app', nonce })), [BUNDLE], RAW_NONCE, options())).rejects.toThrow(/another app/);
    await expect(verifyAppleIdentityToken(await sign(claims({ iss: 'https://evil.example', nonce })), [BUNDLE], RAW_NONCE, options())).rejects.toThrow(/issuer/);
    await expect(verifyAppleIdentityToken(await sign(claims({ exp: NOW / 1000 - 1, nonce })), [BUNDLE], RAW_NONCE, options())).rejects.toThrow(/expired/);
    const other = (await crypto.subtle.generateKey(
      { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
      true,
      ['sign', 'verify'],
    )) as CryptoKeyPair;
    await expect(verifyAppleIdentityToken(await sign(claims({ nonce }), other.privateKey), [BUNDLE], RAW_NONCE, options())).rejects.toThrow(/not signed by Apple/);
    await expect(verifyAppleIdentityToken('not-a-token', [BUNDLE], RAW_NONCE, options())).rejects.toThrow(/malformed/);
  });
});

describe('appleAudiences', () => {
  it('reads the bundle ids for one project', () => {
    const env = { APPLE_AUDIENCES: JSON.stringify({ marginalia: [BUNDLE], other: 'x.y' }) } as Env;
    expect(appleAudiences(env, 'marginalia')).toEqual([BUNDLE]);
    expect(appleAudiences(env, 'other')).toEqual(['x.y']);
    expect(appleAudiences(env, 'missing')).toEqual([]);
    expect(appleAudiences({} as Env, 'marginalia')).toEqual([]);
  });
});

describe('AppleService.signIn', () => {
  const env = { APPLE_AUDIENCES: JSON.stringify({ marginalia: [BUNDLE] }) } as Env;
  const project = { id: 'marginalia', enabled: true, userTableName: 'users_marginalia' };
  const active = (over = {}) => ({
    id: 'u1', email: 'member@example.com', status: 'active', displayName: null, emailVerified: true, ...over,
  });
  let identityToken: string;

  beforeEach(async () => {
    vi.restoreAllMocks();
    vi.spyOn(projectService, 'getProject').mockResolvedValue(project as any);
    vi.spyOn(userService, 'updateLastLogin').mockResolvedValue();
    vi.spyOn(userService, 'updateUser').mockResolvedValue(active() as any);
    vi.spyOn(userService, 'createUser').mockResolvedValue(active({ id: 'new' }) as any);
    vi.spyOn(jwtService, 'generateAccessToken').mockResolvedValue('access');
    vi.spyOn(authService, 'issueRefreshToken').mockResolvedValue('refresh');
    vi.spyOn(signInNonceService, 'consume').mockResolvedValue();
    vi.spyOn(providerIdentityService, 'findUserByProvider').mockResolvedValue(null);
    vi.spyOn(providerIdentityService, 'link').mockResolvedValue({
      id: 'identity-1', projectId: 'marginalia', userId: 'u1', provider: 'apple',
      providerUserId: 'apple-sub-1', rawUserData: null, email: 'member@example.com',
      emailVerified: true, linkedAt: '2026-10-06 12:00:00',
    });
    identityToken = await sign(claims({ nonce: await sha256Hex(RAW_NONCE) }));
  });

  const signIn = (over: Record<string, unknown> = {}) => new AppleService().signIn(
    env,
    'marginalia',
    { identityToken, nonce: RAW_NONCE, ...over },
    options(),
  );

  it('signs in the account already linked to this Apple id', async () => {
    vi.spyOn(providerIdentityService, 'findUserByProvider').mockResolvedValue(active() as any);

    const result = await signIn();

    expect(result).toMatchObject({ accessToken: 'access', refreshToken: 'refresh', user: { id: 'u1' } });
    expect(result.accountCreated).toBe(false);
  });

  it('joins a password account with the same verified email', async () => {
    vi.spyOn(userService, 'getUserByEmail').mockResolvedValue(active() as any);
    const update = vi.spyOn(userService, 'updateUser').mockResolvedValue(active() as any);

    const result = await signIn();

    expect(providerIdentityService.link).toHaveBeenCalledWith(
      env, 'marginalia', 'u1', 'apple', 'apple-sub-1',
      expect.objectContaining({ email: 'member@example.com', emailVerified: true }),
    );
    expect(update).toHaveBeenCalledWith(env, 'users_marginalia', 'u1', { emailVerified: true });
    expect(result.accountCreated).toBe(false);
  });

  it('joins an account that already has a Google identity, and keeps its password', async () => {
    const existing = active({ passwordHash: 'hash', emailVerified: true });
    vi.spyOn(userService, 'getUserByEmail').mockResolvedValue(existing as any);
    vi.spyOn(userService, 'updateUser').mockResolvedValue(existing as any);

    const result = await signIn();

    expect(providerIdentityService.link).toHaveBeenCalledWith(
      env, 'marginalia', 'u1', 'apple', 'apple-sub-1',
      expect.objectContaining({ email: 'member@example.com' }),
    );
    // The password and the other way in stay as they are.
    expect(userService.updateUser).toHaveBeenCalledWith(env, 'users_marginalia', 'u1', { emailVerified: true });
    expect(result.accountCreated).toBe(false);
  });

  it('opens an account for a hidden relay address', async () => {
    identityToken = await sign(claims({
      email: 'Relay@Privaterelay.Appleid.com',
      nonce: await sha256Hex(RAW_NONCE),
    }));
    vi.spyOn(userService, 'getUserByEmail').mockResolvedValue(null);
    const create = vi.spyOn(userService, 'createUser').mockResolvedValue(active({ id: 'new' }) as any);
    vi.spyOn(userService, 'updateUser').mockResolvedValue(active({ id: 'new' }) as any);

    const result = await signIn();

    expect(create.mock.calls[0][2]).toMatchObject({ email: 'relay@privaterelay.appleid.com' });
    expect(providerIdentityService.link).toHaveBeenCalledWith(
      env, 'marginalia', 'new', 'apple', 'apple-sub-1',
      expect.objectContaining({ email: 'relay@privaterelay.appleid.com' }),
    );
    expect(result.accountCreated).toBe(true);
  });

  it('refuses an account whose address was never confirmed, and takes nothing away', async () => {
    vi.spyOn(userService, 'getUserByEmail').mockResolvedValue(active({ emailVerified: false }) as any);

    await expect(signIn()).rejects.toThrow(/password/);
    expect(providerIdentityService.link).not.toHaveBeenCalled();
    expect(userService.updateUser).not.toHaveBeenCalled();
    expect(userService.createUser).not.toHaveBeenCalled();
  });

  it('does not give a suspended account a new way in', async () => {
    vi.spyOn(userService, 'getUserByEmail').mockResolvedValue(active({ status: 'suspended' }) as any);

    await expect(signIn()).rejects.toThrow(/not active/);
    expect(providerIdentityService.link).not.toHaveBeenCalled();
  });

  it('refuses an Apple sign-in that shared no address', async () => {
    identityToken = await sign(claims({ email: undefined, nonce: await sha256Hex(RAW_NONCE) }));

    await expect(signIn()).rejects.toThrow('Apple did not share a verified email address');
  });

  it('refuses a replayed sign-in request', async () => {
    vi.spyOn(signInNonceService, 'consume').mockRejectedValue(
      new AuthenticationError('This sign-in request has already been used. Try again.'),
    );

    await expect(signIn()).rejects.toThrow(/already been used/);
  });

  it('refuses an unconfigured project and a suspended account', async () => {
    await expect(new AppleService().signIn({} as Env, 'marginalia', { identityToken, nonce: RAW_NONCE }, options()))
      .rejects.toThrow(/not configured/);
    vi.spyOn(providerIdentityService, 'findUserByProvider').mockResolvedValue(active({ status: 'suspended' }) as any);
    await expect(signIn()).rejects.toThrow(/not active/);
  });

  describe('the authorization code', () => {
    beforeEach(() => {
      vi.spyOn(userService, 'getUserByEmail').mockResolvedValue(null);
      vi.spyOn(appleGrantService, 'consumeAuthorizationCode').mockResolvedValue();
      vi.spyOn(appleGrantService, 'isConfigured').mockReturnValue(true);
      vi.spyOn(appleGrantService, 'exchangeAuthorizationCode').mockResolvedValue('the-refresh-token');
      vi.spyOn(appleGrantService, 'recordGrant').mockResolvedValue();
    });

    it('exchanges the code and keeps the grant', async () => {
      const result = await signIn({ authorizationCode: 'the-code' });

      expect(result.accessToken).toBe('access');
      expect(appleGrantService.consumeAuthorizationCode).toHaveBeenCalledWith(env, 'marginalia', 'the-code');
      expect(appleGrantService.exchangeAuthorizationCode).toHaveBeenCalledWith(env, 'marginalia', 'the-code');
      expect(appleGrantService.recordGrant).toHaveBeenCalledWith(
        env, 'marginalia', 'u1', 'apple-sub-1', 'the-refresh-token', 'open', null,
      );
    });

    it('refuses a code that was already used', async () => {
      vi.spyOn(appleGrantService, 'consumeAuthorizationCode').mockRejectedValue(
        new AuthenticationError('This authorization code has already been used. Sign in again.'),
      );

      await expect(signIn({ authorizationCode: 'the-code' }))
        .rejects.toThrow('This authorization code has already been used. Sign in again.');
      expect(appleGrantService.recordGrant).not.toHaveBeenCalled();
    });

    it('keeps a sign-in without a code exactly as it was', async () => {
      const result = await signIn();

      expect(result.accessToken).toBe('access');
      expect(appleGrantService.consumeAuthorizationCode).not.toHaveBeenCalled();
      expect(appleGrantService.exchangeAuthorizationCode).not.toHaveBeenCalled();
      expect(appleGrantService.recordGrant).not.toHaveBeenCalled();
    });

    it('signs the member in even when the exchange fails', async () => {
      vi.spyOn(appleGrantService, 'exchangeAuthorizationCode').mockRejectedValue(
        new Error('Apple did not accept the authorization code (status 400)'),
      );

      const result = await signIn({ authorizationCode: 'the-code' });

      expect(result.accessToken).toBe('access');
      expect(result.refreshToken).toBe('refresh');
      expect(appleGrantService.recordGrant).toHaveBeenCalledWith(
        env, 'marginalia', 'u1', 'apple-sub-1', null, 'not_configured',
        expect.stringContaining('Apple did not accept the authorization code'),
      );
    });

    it('keeps the grant unended when no credential is configured', async () => {
      vi.spyOn(appleGrantService, 'isConfigured').mockReturnValue(false);

      await signIn({ authorizationCode: 'the-code' });

      expect(appleGrantService.exchangeAuthorizationCode).not.toHaveBeenCalled();
      expect(appleGrantService.recordGrant).toHaveBeenCalledWith(
        env, 'marginalia', 'u1', 'apple-sub-1', null, 'not_configured',
        expect.stringContaining('not configured'),
      );
    });
  });
});
