import type { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { authService, REFRESH_ROTATION_GRACE_SECONDS } from '../../src/services/auth-service';
import { hashToken } from '../../src/utils/crypto';
import type { Env } from '../../src/types';
import { d1, insertProject, migratedDatabase } from '../helpers/sqlite-d1';

/**
 * A refresh that is answered and then lost on the way must not lose the sign-in.
 *
 * The service replaces a refresh token as it answers. If the answer never reaches the phone, the phone
 * still holds the token that was just replaced, and the next refresh is refused. The refusal is
 * indistinguishable from a session that was really ended, so the member is signed out.
 *
 * Inside a short grace window the token that was just replaced still works, so the sign-in survives.
 * A sign-out and an ended session are never undone this way.
 */
const TOKEN = 'the-token-the-phone-holds';
const TOKEN_HASH = await hashToken(TOKEN);

describe('A refresh token that was just replaced', () => {
  let sqlite: DatabaseSync;
  let env: Env;

  /** A token row, with the reason and the time it was replaced at. */
  const insertToken = (options: {
    id?: string;
    revoked?: boolean;
    revokedReason?: string | null;
    revokedAt?: string | null;
    expiresAt?: string;
  } = {}) => {
    sqlite.prepare(
      `INSERT INTO refresh_tokens
       (id, project_id, user_id, token_hash, device_name, user_agent, ip_address, expires_at, revoked, revoked_at, revoked_reason, created_at, last_used_at)
       VALUES (?, 'calisthenics_care', 'user-1', ?, 'Member iPhone', 'fixture-agent', '127.0.0.1', ?, ?, ?, ?, '2026-01-01 00:00:00', '2026-01-02 00:00:00')`
    ).run(
      options.id ?? 'token-1',
      TOKEN_HASH,
      options.expiresAt ?? new Date(Date.now() + 86400000).toISOString(),
      options.revoked ? 1 : 0,
      options.revokedAt ?? null,
      options.revokedReason ?? null
    );
  };

  const row = (id: string) => sqlite.prepare(
    `SELECT revoked, revoked_at, revoked_reason FROM refresh_tokens WHERE id = ?`
  ).get(id) as { revoked: number; revoked_at: string | null; revoked_reason: string | null };

  beforeEach(() => {
    sqlite = migratedDatabase();
    insertProject(sqlite, 'calisthenics_care', 'Calisthenics Care');
    sqlite.prepare(
      `INSERT INTO calisthenics_care_users (id, email, email_verified, display_name, status)
       VALUES ('user-1', 'member@example.com', 1, 'Member', 'active')`
    ).run();
    env = { DB: d1(sqlite) } as unknown as Env;
  });

  afterEach(() => sqlite.close());

  it('still works when it was replaced a moment ago, so a lost answer does not lose the sign-in', async () => {
    insertToken({
      revoked: true,
      revokedReason: 'rotated',
      revokedAt: new Date(Date.now() - 5000).toISOString(),
    });

    const result = await authService.refreshToken(env, 'calisthenics_care', TOKEN);

    expect(result.accessToken.length).toBeGreaterThan(0);
    expect(result.refreshToken.length).toBeGreaterThan(0);
    expect(result.refreshToken).not.toBe(TOKEN);
  });

  it('does not widen the window: the token that was replaced stays replaced', async () => {
    const replacedAt = new Date(Date.now() - 5000).toISOString();
    insertToken({ revoked: true, revokedReason: 'rotated', revokedAt: replacedAt });

    await authService.refreshToken(env, 'calisthenics_care', TOKEN);

    expect(row('token-1').revoked_at).toBe(replacedAt);
  });

  it('is refused once the window has passed', async () => {
    insertToken({
      revoked: true,
      revokedReason: 'rotated',
      revokedAt: new Date(Date.now() - (REFRESH_ROTATION_GRACE_SECONDS + 60) * 1000).toISOString(),
    });

    await expect(authService.refreshToken(env, 'calisthenics_care', TOKEN))
      .rejects.toThrow('Invalid refresh token');
  });

  it('is refused when the member signed out, however recent the sign-out was', async () => {
    insertToken({
      revoked: true,
      revokedReason: 'user_logout',
      revokedAt: new Date(Date.now() - 1000).toISOString(),
    });

    await expect(authService.refreshToken(env, 'calisthenics_care', TOKEN))
      .rejects.toThrow('Invalid refresh token');
  });

  it('is refused when the session was ended by the member, however recent it was', async () => {
    insertToken({
      revoked: true,
      revokedReason: 'ended_by_member',
      revokedAt: new Date(Date.now() - 1000).toISOString(),
    });

    await expect(authService.refreshToken(env, 'calisthenics_care', TOKEN))
      .rejects.toThrow('Invalid refresh token');
  });

  it('is refused when every token was revoked', async () => {
    insertToken({
      revoked: true,
      revokedReason: 'all_tokens_revoked',
      revokedAt: new Date(Date.now() - 1000).toISOString(),
    });

    await expect(authService.refreshToken(env, 'calisthenics_care', TOKEN))
      .rejects.toThrow('Invalid refresh token');
  });

  it('works as it always did when the token was never replaced', async () => {
    insertToken();

    const result = await authService.refreshToken(env, 'calisthenics_care', TOKEN);

    expect(result.refreshToken.length).toBeGreaterThan(0);
    expect(row('token-1').revoked).toBe(1);
    expect(row('token-1').revoked_reason).toBe('rotated');
  });

  it('gives a token that works in its turn', async () => {
    insertToken();

    const first = await authService.refreshToken(env, 'calisthenics_care', TOKEN);
    const second = await authService.refreshToken(env, 'calisthenics_care', first.refreshToken);

    expect(second.accessToken.length).toBeGreaterThan(0);
    expect(second.refreshToken).not.toBe(first.refreshToken);
  });

  it('keeps the name of the device, so the account can still say which device this is', async () => {
    insertToken();

    const result = await authService.refreshToken(env, 'calisthenics_care', TOKEN);

    const replaced = sqlite.prepare(
      `SELECT device_name FROM refresh_tokens WHERE token_hash = ?`
    ).get(await hashToken(result.refreshToken)) as { device_name: string | null };
    expect(replaced.device_name).toBe('Member iPhone');
  });

  it('does not answer a token that was never issued', async () => {
    await expect(authService.refreshToken(env, 'calisthenics_care', 'a-token-nobody-has'))
      .rejects.toThrow('Invalid refresh token');
  });

  describe('and the session then ended', () => {
    const PROJECTS = ['calisthenics_care', 'other_app'];

    /** A member signed in on a phone that renewed its session a moment ago, and the two tokens it was given. */
    const renewed = async (projectId: string, userId = 'member') => {
      sqlite.prepare(`INSERT OR IGNORE INTO ${projectId}_users (id, email, status) VALUES (?, ?, 'active')`)
        .run(userId, `${userId}@ended.example.com`);
      const replaced = await authService.issueRefreshToken(env, projectId, userId, 'Phone');
      const { refreshToken: current } = await authService.refreshToken(env, projectId, replaced);
      return { replaced, current };
    };

    const refused = (projectId: string, token: string) =>
      expect(authService.refreshToken(env, projectId, token)).rejects.toThrow('Invalid refresh token');

    const sessionId = async (token: string) =>
      (sqlite.prepare('SELECT id FROM refresh_tokens WHERE token_hash = ?').get(await hashToken(token)) as { id: string }).id;

    beforeEach(() => insertProject(sqlite, 'other_app', 'Other App'));

    it.each(PROJECTS)('does not undo a sign-out in %s', async projectId => {
      const { replaced, current } = await renewed(projectId);
      await authService.logout(env, current);
      await refused(projectId, current);
      await refused(projectId, replaced);
    });

    it.each(PROJECTS)('does not bring back a session the member ended in %s', async projectId => {
      const { replaced, current } = await renewed(projectId);
      expect(await authService.revokeSession(env, projectId, 'member', await sessionId(current))).toBe(true);
      await refused(projectId, replaced);
    });

    it.each(PROJECTS)('does not bring back another session the member ended in %s', async projectId => {
      const { replaced } = await renewed(projectId);
      const here = await authService.issueRefreshToken(env, projectId, 'member', 'Laptop');
      expect(await authService.endOtherSessions(env, projectId, 'member', here))
        .toEqual({ ended: 1, signedInBefore: 2, signedInAfter: 1 });
      await refused(projectId, replaced);
      expect((await authService.refreshToken(env, projectId, here)).refreshToken).toBeTruthy();
    });

    it.each(PROJECTS)('does not survive the end of every session in %s', async projectId => {
      const { replaced, current } = await renewed(projectId);
      await authService.revokeAllUserTokens(env, projectId, 'member');
      await refused(projectId, current);
      await refused(projectId, replaced);
    });

    it('leaves other members and other projects as they were', async () => {
      const ended = await renewed('other_app');
      const neighbour = await renewed('other_app', 'neighbour');
      const elsewhere = await renewed('calisthenics_care');
      await authService.logout(env, ended.current);
      await authService.revokeAllUserTokens(env, 'other_app', 'member');
      expect((await authService.refreshToken(env, 'other_app', neighbour.replaced)).refreshToken).toBeTruthy();
      expect((await authService.refreshToken(env, 'calisthenics_care', elsewhere.replaced)).refreshToken).toBeTruthy();
    });
  });
});
