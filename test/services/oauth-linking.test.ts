import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { OAuthService } from '../../src/services/oauth-service';
import { projectService } from '../../src/services/project-service';
import { userService } from '../../src/services/user-service';
import { providerIdentityService } from '../../src/services/provider-identity-service';
import { jwtService } from '../../src/services/jwt-service';
import { authService } from '../../src/services/auth-service';
import type { Env } from '../../src/types';

const REDIRECT = 'https://health.sharpthought.app/auth/google/callback';
const project = { id: 'calisthenics_care', userTableName: 'users_calisthenics_care', redirectUrls: [REDIRECT] };
const user = (over: Record<string, unknown> = {}) => ({ id: 'u1', email: 'member@example.com', status: 'active', emailVerified: true,
  ...over });

/** Google answers the token exchange, then userinfo with the given fields. */
function google(userInfo: Record<string, unknown>) {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => String(url).includes('token')
    ? Response.json({ access_token: 'google-access' })
    : Response.json({ id: 'google-sub-1', email: 'member@example.com', name: 'Member', ...userInfo })));
}

describe('OAuth sign-in with an email that already has an account', () => {
  const service = new OAuthService();
  const env = { DB: {} } as unknown as Env;
  const callback = () => service.handleCallback(env, 'calisthenics_care', 'google', 'code', REDIRECT, 'verifier');

  beforeEach(() => {
    vi.spyOn(service as any, 'getProvider').mockResolvedValue({ clientId: 'id', clientSecret: 'secret',
      tokenUrl: 'https://oauth2.googleapis.com/token', userInfoUrl: 'https://www.googleapis.com/oauth2/v2/userinfo' });
    vi.spyOn(projectService, 'getProject').mockResolvedValue(project as any);
    vi.spyOn(providerIdentityService, 'findUserByProvider').mockResolvedValue(null);
    vi.spyOn(providerIdentityService, 'link').mockResolvedValue({
      id: 'identity-1', projectId: 'calisthenics_care', userId: 'u1', provider: 'google',
      providerUserId: 'google-sub-1', rawUserData: null, email: 'member@example.com',
      emailVerified: true, linkedAt: '2026-10-15 12:00:00',
    });
    vi.spyOn(jwtService, 'generateAccessToken').mockResolvedValue('access');
    vi.spyOn(authService, 'issueRefreshToken').mockResolvedValue('refresh');
  });
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  it('joins a Google-verified email to the existing password account and keeps its password', async () => {
    google({ verified_email: true });
    vi.spyOn(userService, 'getUserByEmail').mockResolvedValue(user() as any);
    const update = vi.spyOn(userService, 'updateUser').mockResolvedValue(user() as any);
    const revoke = vi.spyOn(authService, 'revokeAllUserTokens').mockResolvedValue();
    const result = await callback();
    expect(result.user.id).toBe('u1');
    expect(providerIdentityService.link).toHaveBeenCalledWith(env, 'calisthenics_care', 'u1', 'google', 'google-sub-1',
      expect.objectContaining({ email: 'member@example.com', emailVerified: true }), true);
    expect(update.mock.calls[0][3]).not.toHaveProperty('passwordHash');
    expect(revoke).not.toHaveBeenCalled();
  });

  it('joins an account that already has another provider, instead of refusing it', async () => {
    google({ verified_email: true });
    vi.spyOn(userService, 'getUserByEmail').mockResolvedValue(user({ passwordHash: 'hash' }) as any);
    vi.spyOn(userService, 'updateUser').mockResolvedValue(user({ passwordHash: 'hash' }) as any);
    const revoke = vi.spyOn(authService, 'revokeAllUserTokens').mockResolvedValue();

    const result = await callback();

    expect(result.user.id).toBe('u1');
    expect(providerIdentityService.link).toHaveBeenCalledWith(env, 'calisthenics_care', 'u1', 'google', 'google-sub-1',
      expect.objectContaining({ email: 'member@example.com' }), true);
    expect(revoke).not.toHaveBeenCalled();
  });

  it('refuses an account whose email was never confirmed, and keeps its password and sessions', async () => {
    google({ verified_email: true });
    vi.spyOn(userService, 'getUserByEmail').mockResolvedValue(user({ emailVerified: false, passwordHash: 'hash' }) as any);
    const update = vi.spyOn(userService, 'updateUser').mockResolvedValue(user() as any);
    const revoke = vi.spyOn(authService, 'revokeAllUserTokens').mockResolvedValue();

    await expect(callback()).rejects.toThrow(/not confirmed yet/);

    expect(providerIdentityService.link).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
    expect(revoke).not.toHaveBeenCalled();
  });

  it('refuses an account that is not active', async () => {
    google({ verified_email: true });
    vi.spyOn(userService, 'getUserByEmail').mockResolvedValue(user({ status: 'suspended' }) as any);
    const link = vi.spyOn(providerIdentityService, 'link');

    await expect(callback()).rejects.toThrow(/not active/);

    expect(link).not.toHaveBeenCalled();
  });

  it('refuses when Google has not verified the email', async () => {
    google({ verified_email: false });
    vi.spyOn(userService, 'getUserByEmail').mockResolvedValue(user() as any);
    await expect(callback()).rejects.toThrow(/login with password first/);
    expect(providerIdentityService.link).not.toHaveBeenCalled();
  });

  it('marks a new Google account as verified', async () => {
    google({ verified_email: true });
    vi.spyOn(userService, 'getUserByEmail').mockResolvedValue(null);
    vi.spyOn(userService, 'createUser').mockResolvedValue(user({ emailVerified: false }) as any);
    const update = vi.spyOn(userService, 'updateUser').mockResolvedValue(user() as any);
    await callback();
    expect(update).toHaveBeenCalledWith(env, project.userTableName, 'u1', { emailVerified: true });
    expect(providerIdentityService.link).toHaveBeenCalledWith(env, 'calisthenics_care', 'u1', 'google', 'google-sub-1',
      expect.objectContaining({ email: 'member@example.com' }));
  });
});
