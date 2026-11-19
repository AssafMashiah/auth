import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { authService, REFRESH_ROTATION_GRACE_SECONDS } from '../../src/services/auth-service';
import { projectService } from '../../src/services/project-service';
import { hashToken } from '../../src/utils/crypto';
import type { Env, Project } from '../../src/types';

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

const USER_TABLE = 'calisthenics_care_users';

const USER_TABLE_DDL = `
  CREATE TABLE ${USER_TABLE} (
    id TEXT PRIMARY KEY,
    email TEXT UNIQUE NOT NULL,
    email_verified INTEGER DEFAULT 0,
    phone TEXT,
    phone_verified INTEGER DEFAULT 0,
    password_hash TEXT,
    display_name TEXT,
    avatar_url TEXT,
    metadata TEXT,
    status TEXT DEFAULT 'active' CHECK (status IN ('active','suspended','deleted')),
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
    last_login_at TEXT
  );
`;

const project: Project = {
  id: 'calisthenics_care',
  name: 'Calisthenics Care',
  description: null,
  environment: 'production',
  jwtSecret: 'fixture-jwt',
  jwtAlgorithm: 'HS256',
  jwtExpirySeconds: 3600,
  refreshTokenExpirySeconds: 604800,
  enabled: true,
  userTableName: USER_TABLE,
  siteUrl: 'https://health.sharpthought.app',
  redirectUrls: null,
  createdAt: '2026-01-01 00:00:00',
  updatedAt: '2026-01-01 00:00:00',
  createdBy: null,
};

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
    sqlite = new DatabaseSync(':memory:');
    for (const file of readdirSync('migrations').filter(name => name.endsWith('.sql')).sort()) {
      sqlite.exec(readFileSync(join('migrations', file), 'utf8'));
    }
    sqlite.exec(USER_TABLE_DDL);
    sqlite.exec(
      `INSERT INTO projects (id, name, jwt_secret, user_table_name, site_url)
       VALUES ('calisthenics_care', 'Calisthenics Care', 'fixture-jwt', '${USER_TABLE}', 'https://health.sharpthought.app')`
    );
    sqlite.prepare(
      `INSERT INTO ${USER_TABLE} (id, email, email_verified, display_name, status)
       VALUES ('user-1', 'member@example.com', 1, 'Member', 'active')`
    ).run();
    env = { DB: d1(sqlite) } as unknown as Env;
    vi.spyOn(projectService, 'getProject').mockResolvedValue(project);
  });

  afterEach(() => { vi.restoreAllMocks(); sqlite.close(); });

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
});
