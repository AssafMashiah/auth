import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../admin/src/lib/api';
import { EXPIRY_CHOICES, mcpConfig, TOKEN_VARIABLE, tokenState } from '../../admin/src/lib/api-tokens';
import { createApiTokenSchema } from '../../src/utils/validation';

const now = Date.parse('2026-12-17T12:00:00.000Z');
const inDays = (days: number) => new Date(now + days * 86400_000).toISOString();

describe('the state of an API token', () => {
  it('is active until it expires', () => {
    expect(tokenState({ expiresAt: inDays(30), revokedAt: null }, now)).toBe('active');
    expect(tokenState({ expiresAt: inDays(-1), revokedAt: null }, now)).toBe('expired');
  });

  it('warns in the last two weeks', () => {
    expect(tokenState({ expiresAt: inDays(14), revokedAt: null }, now)).toBe('expiring');
    expect(tokenState({ expiresAt: inDays(15), revokedAt: null }, now)).toBe('active');
  });

  it('stays revoked, whatever its expiry says', () => {
    expect(tokenState({ expiresAt: inDays(30), revokedAt: inDays(-2) }, now)).toBe('revoked');
    expect(tokenState({ expiresAt: inDays(-1), revokedAt: inDays(-2) }, now)).toBe('revoked');
  });
});

describe('the form for a new token', () => {
  it('offers only lifetimes the API accepts', () => {
    for (const { days } of EXPIRY_CHOICES) {
      expect(createApiTokenSchema.safeParse({ name: 'a', scope: 'read', expiresInDays: days }).success).toBe(true);
    }
  });
});

describe('the MCP configuration for another project', () => {
  it('names the server of this service and leaves the token out', () => {
    const config = JSON.parse(mcpConfig('https://auth.example.com'));
    expect(config.mcpServers.auth).toEqual({
      type: 'http',
      url: 'https://auth.example.com/mcp',
      headers: { Authorization: `Bearer \${${TOKEN_VARIABLE}}` },
    });
  });
});

describe('the API client', () => {
  const calls: { url: string; init: RequestInit }[] = [];

  beforeEach(() => {
    calls.length = 0;
    vi.stubGlobal('document', { cookie: 'admin_csrf=csrf-value' });
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return Response.json({ success: true, data: [] });
    }));
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  it('lists, creates and revokes tokens, with the CSRF token on every write', async () => {
    await api.getApiTokens();
    await api.createApiToken({ name: 'agent', scope: 'write', projectId: 'app_one', expiresInDays: 90 });
    await api.revokeApiToken('id/1');

    expect(calls.map(({ url, init }) => [init.method ?? 'GET', url])).toEqual([
      ['GET', '/api/admin/tokens'],
      ['POST', '/api/admin/tokens'],
      ['DELETE', '/api/admin/tokens/id%2F1'],
    ]);
    expect(JSON.parse(calls[1].init.body as string)).toEqual({
      name: 'agent', scope: 'write', projectId: 'app_one', expiresInDays: 90,
    });
    const csrf = calls.map(({ init }) => (init.headers as Record<string, string>)['X-CSRF-Token']);
    expect(csrf).toEqual([undefined, 'csrf-value', 'csrf-value']);
  });
});
