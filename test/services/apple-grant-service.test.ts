import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  appleGrantStatus,
  buildAppleClientSecret,
  consumeAuthorizationCode,
  derToRawSignature,
  exchangeAuthorizationCode,
  hashAuthorizationCode,
  isAuthorizationCodeUsed,
  recordGrant,
  rawToDerSignature,
  revokeGrantAtApple,
} from '../../src/services/apple-grant-service';
import type { Env } from '../../src/types';

/**
 * The grant at Apple, against a real SQLite database built from the migrations.
 * Apple itself is faked: the fetch to appleid.apple.com is the only mock.
 */
function d1(sqlite: DatabaseSync) {
  return {
    prepare(sql: string) {
      const statement = sqlite.prepare(sql);
      let params: SQLInputValue[] = [];
      return {
        bind(...values: SQLInputValue[]) { params = values; return this; },
        async run() { return { success: true, meta: statement.run(...params) }; },
        async all() { return { results: statement.all(...params) }; },
        async first() { return statement.get(...params) ?? null; },
        async raw() {
          statement.setReturnArrays(true);
          return statement.all(...params);
        },
      };
    },
  };
}

const PROJECT = 'marginalia';
const CLIENT_ID = 'app.sharpthought.journal';
const TEAM_ID = 'TEAM123456';
const KEY_ID = 'KEY1234567';
const NOW = Date.parse('2026-11-18T12:00:00Z');

const base64UrlDecode = (value: string) => {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(value.length / 4) * 4, '=');
  return Uint8Array.from(atob(padded), character => character.charCodeAt(0));
};
const decodePart = (part: string) => JSON.parse(new TextDecoder().decode(base64UrlDecode(part)));

/** A .p8 key made for this test run; no credential is kept in the repository. */
let p8 = '';
let publicKey: CryptoKey;

beforeAll(async () => {
  const pair = (await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify'],
  )) as CryptoKeyPair;
  const pkcs8 = new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey));
  const body = btoa(String.fromCharCode(...pkcs8));
  p8 = `-----BEGIN PRIVATE KEY-----\n${body.match(/.{1,64}/g)!.join('\n')}\n-----END PRIVATE KEY-----\n`;

  // The public key of the same .p8: a private key carries its own public part.
  const jwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
  publicKey = await crypto.subtle.importKey(
    'jwk',
    { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y },
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['verify'],
  );
});

describe('AppleGrantService', () => {
  let sqlite: DatabaseSync;
  let env: Env;

  beforeEach(() => {
    sqlite = new DatabaseSync(':memory:');
    for (const file of readdirSync('migrations').filter(name => name.endsWith('.sql')).sort()) {
      sqlite.exec(readFileSync(join('migrations', file), 'utf8'));
    }
    env = {
      DB: d1(sqlite),
      APPLE_CLIENT_ID: CLIENT_ID,
      APPLE_TEAM_ID: TEAM_ID,
      APPLE_KEY_ID: KEY_ID,
      APPLE_PRIVATE_KEY: p8,
      // The refresh token is sealed with the service's own encryption key, the same one the
      // provider secrets are sealed with. The production worker holds it.
      ENCRYPTION_KEY: 'a-synthetic-encryption-key-for-tests',
    } as unknown as Env;
  });
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); sqlite.close(); });

  const insertIdentity = (userId: string, providerUserId: string) => {
    sqlite.prepare(
      `INSERT INTO provider_identities
       (project_id, user_id, provider, provider_user_id, email, email_verified, linked_at)
       VALUES (?, ?, 'apple', ?, 'member@example.com', 1, '2026-02-01 00:00:00')`,
    ).run(PROJECT, userId, providerUserId);
  };

  const grantRow = () =>
    sqlite.prepare(`SELECT * FROM apple_grants`).get() as any;

  describe('hashAuthorizationCode', () => {
    it('is the SHA-256 of the code, and the same code always hashes the same way', async () => {
      const hash = await hashAuthorizationCode('the-code');
      expect(hash).toMatch(/^[0-9a-f]{64}$/);
      expect(hash).toBe(await hashAuthorizationCode('the-code'));
      expect(hash).not.toBe(await hashAuthorizationCode('another-code'));
    });
  });

  describe('buildAppleClientSecret', () => {
    it('is an ES256 JWT with the header and the claims Apple expects', async () => {
      const secret = await buildAppleClientSecret(env, PROJECT, { now: NOW });

      const [header, claims, signature] = secret.split('.');
      expect(decodePart(header)).toEqual({ alg: 'ES256', kid: KEY_ID, typ: 'JWT' });
      expect(decodePart(claims)).toEqual({
        iss: TEAM_ID,
        sub: CLIENT_ID,
        aud: 'https://appleid.apple.com',
        iat: NOW / 1000,
        exp: NOW / 1000 + 3600,
      });
      expect(base64UrlDecode(signature)).toHaveLength(64);
    });

    it('signs with the .p8 key, so the public key of that key verifies it', async () => {
      const secret = await buildAppleClientSecret(env, PROJECT, { now: NOW });
      const [header, claims, signature] = secret.split('.');

      const valid = await crypto.subtle.verify(
        { name: 'ECDSA', hash: 'SHA-256' },
        publicKey,
        base64UrlDecode(signature),
        new TextEncoder().encode(`${header}.${claims}`),
      );

      expect(valid).toBe(true);
    });

    it('refuses to build a secret when the credential is not configured', async () => {
      await expect(buildAppleClientSecret({} as Env, PROJECT))
        .rejects.toThrow(/not configured/);
      await expect(buildAppleClientSecret({ ...env, APPLE_PRIVATE_KEY: '' } as Env, PROJECT))
        .rejects.toThrow(/not configured/);
    });
  });

  describe('the signature conversions', () => {
    it('turns the raw form into DER and back without losing a byte', () => {
      const raw = new Uint8Array(64).map((_, index) => (index * 7 + 3) % 256);

      const der = rawToDerSignature(raw);
      expect(der[0]).toBe(0x30);
      expect(derToRawSignature(der)).toEqual(raw);
      expect(rawToDerSignature(derToRawSignature(der))).toEqual(der);
    });

    it('keeps a leading zero byte out of the number and the sign in', () => {
      const raw = new Uint8Array(64);
      raw[0] = 0x80;
      raw[32] = 0xff;

      const der = rawToDerSignature(raw);
      expect(derToRawSignature(der)).toEqual(raw);
    });

    it('round trips a signature that the public key of the .p8 verifies', async () => {
      const pair = (await crypto.subtle.generateKey(
        { name: 'ECDSA', namedCurve: 'P-256' },
        true,
        ['sign', 'verify'],
      )) as CryptoKeyPair;
      const data = new TextEncoder().encode('the bytes that were signed');
      const raw = new Uint8Array(await crypto.subtle.sign(
        { name: 'ECDSA', hash: 'SHA-256' },
        pair.privateKey,
        data,
      ));

      const der = rawToDerSignature(raw);
      const back = derToRawSignature(der);

      expect(back).toEqual(raw);
      const valid = await crypto.subtle.verify(
        { name: 'ECDSA', hash: 'SHA-256' },
        pair.publicKey,
        back,
        data,
      );
      expect(valid).toBe(true);
    });

    it('refuses a signature that is neither raw nor DER', () => {
      expect(() => derToRawSignature(new Uint8Array([1, 2, 3]))).toThrow(/DER/);
      expect(() => rawToDerSignature(new Uint8Array([1, 2, 3]))).toThrow(/64 bytes/);
    });
  });

  describe('consumeAuthorizationCode', () => {
    it('takes a code once and refuses it a second time', async () => {
      await consumeAuthorizationCode(env, PROJECT, 'the-code');

      expect(await isAuthorizationCodeUsed(env, PROJECT, 'the-code')).toBe(true);
      expect(await isAuthorizationCodeUsed(env, PROJECT, 'another-code')).toBe(false);
      await expect(consumeAuthorizationCode(env, PROJECT, 'the-code'))
        .rejects.toThrow('This authorization code has already been used. Sign in again.');
    });

    it('keeps only the hash of the code', async () => {
      await consumeAuthorizationCode(env, PROJECT, 'the-code');

      const rows = sqlite.prepare(`SELECT code_hash FROM used_authorization_codes`).all() as any[];
      expect(rows).toHaveLength(1);
      expect(rows[0].code_hash).toBe(await hashAuthorizationCode('the-code'));
      expect(JSON.stringify(rows)).not.toContain('the-code');
    });
  });

  describe('exchangeAuthorizationCode', () => {
    it('asks Apple for a refresh token and hands the code over once', async () => {
      const fetchMock = vi.fn(async () => Response.json({ refresh_token: 'the-refresh-token' }));
      vi.stubGlobal('fetch', fetchMock);

      const token = await exchangeAuthorizationCode(env, PROJECT, 'the-code');

      expect(token).toBe('the-refresh-token');
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
      expect(url).toBe('https://appleid.apple.com/auth/token');
      expect((init.headers as Record<string, string>)['Content-Type'])
        .toBe('application/x-www-form-urlencoded');
      const body = new URLSearchParams(init.body as string);
      expect(body.get('grant_type')).toBe('authorization_code');
      expect(body.get('code')).toBe('the-code');
      expect(body.get('client_id')).toBe(CLIENT_ID);
      expect(body.get('client_secret')).toBeTruthy();
    });

    it('fails cleanly when Apple refuses the code, and never shows the code', async () => {
      vi.stubGlobal('fetch', vi.fn(async () => new Response('invalid_grant', { status: 400 })));

      await expect(exchangeAuthorizationCode(env, PROJECT, 'the-code'))
        .rejects.toThrow(/Apple did not accept the authorization code/);
      await expect(exchangeAuthorizationCode(env, PROJECT, 'the-code'))
        .rejects.not.toThrow(/the-code/);
    });

    it('fails cleanly when Apple cannot be reached', async () => {
      vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('network down'); }));

      await expect(exchangeAuthorizationCode(env, PROJECT, 'the-code'))
        .rejects.toThrow(/could not be reached/);
    });

    it('refuses when the credential is not configured', async () => {
      await expect(exchangeAuthorizationCode({ ...env, APPLE_PRIVATE_KEY: '' } as Env, PROJECT, 'the-code'))
        .rejects.toThrow(/not configured/);
    });
  });

  describe('the grant status', () => {
    it('moves from none to not_configured, to open, to ended', async () => {
      expect(await appleGrantStatus(env, PROJECT, 'user-1')).toEqual({ status: 'none', endedAt: null });

      // An Apple identity is connected but the service holds no grant.
      insertIdentity('user-1', 'apple-sub-1');
      expect(await appleGrantStatus(env, PROJECT, 'user-1'))
        .toEqual({ status: 'not_configured', endedAt: null });

      await recordGrant(env, PROJECT, 'user-1', 'apple-sub-1', 'the-refresh-token', 'open', null);
      expect(await appleGrantStatus(env, PROJECT, 'user-1')).toEqual({ status: 'open', endedAt: null });

      vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 200 })));
      const outcome = await revokeGrantAtApple(env, PROJECT, 'user-1');

      expect(outcome.status).toBe('ended');
      expect(outcome.endedAt).toBeTruthy();
      expect(await appleGrantStatus(env, PROJECT, 'user-1'))
        .toEqual({ status: 'ended', endedAt: outcome.endedAt });
    });

    it('keeps the refresh token encrypted and out of sight', async () => {
      await recordGrant(env, PROJECT, 'user-1', 'apple-sub-1', 'the-refresh-token', 'open', null);

      const row = grantRow();
      expect(row.refresh_token).toBeTruthy();
      expect(row.refresh_token).not.toBe('the-refresh-token');
      expect(JSON.stringify(row)).not.toContain('the-refresh-token');
    });
  });

  describe('revokeGrantAtApple', () => {
    beforeEach(async () => {
      await recordGrant(env, PROJECT, 'user-1', 'apple-sub-1', 'the-refresh-token', 'open', null);
    });

    it('ends the grant when Apple confirms', async () => {
      const fetchMock = vi.fn(async () => new Response(null, { status: 200 }));
      vi.stubGlobal('fetch', fetchMock);

      const outcome = await revokeGrantAtApple(env, PROJECT, 'user-1');

      expect(outcome.status).toBe('ended');
      expect(outcome.endedAt).toBeTruthy();
      expect(outcome.detail).toBeNull();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
      expect(url).toBe('https://appleid.apple.com/auth/revoke');
      const body = new URLSearchParams(init.body as string);
      expect(body.get('client_id')).toBe(CLIENT_ID);
      expect(body.get('token')).toBe('the-refresh-token');
      expect(body.get('client_secret')).toBeTruthy();
    });

    it('says the truth when Apple does not confirm the revocation', async () => {
      vi.stubGlobal('fetch', vi.fn(async () => new Response('invalid_request', { status: 400 })));

      const outcome = await revokeGrantAtApple(env, PROJECT, 'user-1');

      expect(outcome.status).toBe('open');
      expect(outcome.endedAt).toBeNull();
      expect(outcome.detail).toMatch(/did not confirm/);
      expect(grantRow().status).toBe('open');
      expect(grantRow().ended_at).toBeNull();
    });

    it('says the truth when Apple cannot be reached', async () => {
      vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('network down'); }));

      const outcome = await revokeGrantAtApple(env, PROJECT, 'user-1');

      expect(outcome.status).toBe('open');
      expect(outcome.detail).toMatch(/could not be reached/);
    });

    it('does not call Apple when the credential is not configured', async () => {
      const fetchMock = vi.fn(async () => new Response(null, { status: 200 }));
      vi.stubGlobal('fetch', fetchMock);
      const bare = { ...env, APPLE_PRIVATE_KEY: '', APPLE_CLIENT_ID: '' } as unknown as Env;

      const outcome = await revokeGrantAtApple(bare, PROJECT, 'user-1');

      expect(outcome.status).toBe('not_configured');
      expect(outcome.detail).toMatch(/not configured/);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('does not call Apple when the account holds no refresh token', async () => {
      const fetchMock = vi.fn(async () => new Response(null, { status: 200 }));
      vi.stubGlobal('fetch', fetchMock);
      await recordGrant(env, PROJECT, 'user-2', 'apple-sub-2', null, 'not_configured', 'the reason');

      const outcome = await revokeGrantAtApple(env, PROJECT, 'user-2');

      expect(outcome.status).toBe('not_configured');
      expect(outcome.detail).toMatch(/No Apple refresh token/);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('asks Apple only once when the grant is already ended', async () => {
      const fetchMock = vi.fn(async () => new Response(null, { status: 200 }));
      vi.stubGlobal('fetch', fetchMock);

      const first = await revokeGrantAtApple(env, PROJECT, 'user-1');
      const second = await revokeGrantAtApple(env, PROJECT, 'user-1');

      expect(second.status).toBe('ended');
      expect(second.endedAt).toBe(first.endedAt);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
  });
});
