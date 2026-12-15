import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import app from '../../src/index';
import { jwtService } from '../../src/services/jwt-service';
import { emailService } from '../../src/services/email-service';
import { accountEventEmailService } from '../../src/services/account-event-email-service';
import { hashPassword, hashToken } from '../../src/utils/crypto';
import type { Env, Project } from '../../src/types';

/**
 * The notices of the account events, over the real service and a real SQLite database built from the
 * migrations. Only the mail is mocked.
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
    /**
     * D1 runs a batch as one transaction: every statement of it, or none of them.
     */
    async batch(statements: { run(): Promise<unknown> }[]) {
      sqlite.exec('BEGIN');
      try {
        const results = [];
        for (const statement of statements) results.push(await statement.run());
        sqlite.exec('COMMIT');
        return results;
      } catch (error) {
        sqlite.exec('ROLLBACK');
        throw error;
      }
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
    oauth_provider TEXT,
    oauth_provider_user_id TEXT,
    oauth_raw_user_data TEXT,
    display_name TEXT,
    avatar_url TEXT,
    metadata TEXT,
    status TEXT DEFAULT 'active' CHECK (status IN ('active','suspended','deleted')),
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
    last_login_at TEXT,
    UNIQUE(oauth_provider, oauth_provider_user_id)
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

describe('The account event notices', () => {
  let sqlite: DatabaseSync;
  let env: Env;
  let token: string;

  const request = (method: string, path: string, body?: any, auth = true) => {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (auth && token) headers.Authorization = `Bearer ${token}`;
    return app.fetch(
      new Request(`http://localhost${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
      env
    );
  };

  const insertUser = (overrides: Record<string, any> = {}) => {
    sqlite.prepare(
      `INSERT INTO ${USER_TABLE}
       (id, email, email_verified, password_hash, display_name, status)
       VALUES ('user-1', 'member@example.com', 1, NULL, 'Member', 'active')`
    ).run();
    for (const [column, value] of Object.entries(overrides)) {
      sqlite.prepare(`UPDATE ${USER_TABLE} SET ${column} = ? WHERE id = 'user-1'`).run(value);
    }
  };

  /** A one-time link of a kind: a reset link or an address-change link. */
  const insertToken = async (
    tokenType: 'recovery' | 'email_change',
    token: string,
    email: string,
    payload?: Record<string, unknown>
  ) => {
    const now = Math.floor(Date.now() / 1000);
    sqlite.prepare(
      `INSERT INTO one_time_tokens
       (project_id, user_id, email, token_hash, token_type, payload, expires_at, used_at, created_at, attempts)
       VALUES ('calisthenics_care', 'user-1', ?, ?, ?, ?, ?, NULL, ?, 0)`
    ).run(email, await hashToken(token), tokenType, payload ? JSON.stringify(payload) : null, now + 3600, now);
  };

  /** A session of the member, on a device, still signed in. */
  const insertSession = async (id: string, token: string) => {
    sqlite.prepare(
      `INSERT INTO refresh_tokens
       (id, project_id, user_id, token_hash, device_name, user_agent, ip_address, expires_at, revoked, created_at, last_used_at)
       VALUES (?, 'calisthenics_care', 'user-1', ?, 'Member iPhone', 'fixture-agent', '127.0.0.1', ?, 0, '2026-01-01 00:00:00', '2026-01-02 00:00:00')`
    ).run(id, await hashToken(token), new Date(Date.now() + 86400000).toISOString());
  };

  /** The notices that went out, in order. */
  const notices = () =>
    (emailService.sendProjectTemplate as any).mock.calls.map((call: any[]) => ({
      to: call[1],
      template: call[3],
    }));

  const auditRows = () =>
    sqlite
      .prepare(`SELECT event_status, event_data FROM audit_logs
                 WHERE event_type = 'account_event_email' ORDER BY rowid`)
      .all() as any[];

  beforeEach(async () => {
    sqlite = new DatabaseSync(':memory:');
    for (const file of readdirSync('migrations').filter(name => name.endsWith('.sql')).sort()) {
      sqlite.exec(readFileSync(join('migrations', file), 'utf8'));
    }
    sqlite.exec(USER_TABLE_DDL);
    sqlite.exec(
      `INSERT INTO projects (id, name, jwt_secret, user_table_name, site_url)
       VALUES ('calisthenics_care', 'Calisthenics Care', 'fixture-jwt', '${USER_TABLE}', 'https://health.sharpthought.app')`
    );
    env = {
      DB: d1(sqlite),
      EMAIL_CONFIRMATION_BASE_URL: 'https://health.sharpthought.app',
    } as unknown as Env;
    vi.spyOn(emailService, 'sendProjectTemplate').mockResolvedValue(undefined);
    token = await jwtService.generateAccessToken(project, 'user-1', 'member@example.com');
  });

  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); sqlite.close(); });

  it('tells the account that the password changed', async () => {
    insertUser();

    const response = await request('POST', '/api/auth/calisthenics_care/account/password', {
      newPassword: 'StrongPass1',
    });

    expect(response.status).toBe(200);
    expect(notices()).toEqual([{ to: 'member@example.com', template: 'password_changed' }]);
  });

  it('tells the account that the password was reset', async () => {
    insertUser();
    await insertToken('recovery', 'the-reset-token', 'member@example.com');

    const response = await request('POST', '/api/auth/calisthenics_care/reset-password', {
      token: 'the-reset-token',
      newPassword: 'StrongPass1',
    });

    expect(response.status).toBe(200);
    expect(notices()).toEqual([{ to: 'member@example.com', template: 'password_changed' }]);
  });

  it('tells both addresses that the address changed', async () => {
    insertUser();
    await insertToken('email_change', 'the-change-token', 'new@example.com', {
      previousEmail: 'member@example.com',
    });

    const response = await request(
      'GET', '/api/auth/calisthenics_care/account/email/confirm?token=the-change-token', undefined, false
    );

    expect(response.status).toBe(200);
    expect(notices()).toEqual([
      { to: 'new@example.com', template: 'address_changed' },
      { to: 'member@example.com', template: 'address_changed' },
    ]);
  });

  it('says nothing to an old address that was never confirmed, and writes the refusal down', async () => {
    // The address of the account was never confirmed: it is not the address of the account, and a
    // notice to it would tell a stranger that the account moved.
    insertUser({ email_verified: 0 });
    await insertToken('email_change', 'the-change-token', 'new@example.com', {
      previousEmail: 'member@example.com',
    });

    const response = await request(
      'GET', '/api/auth/calisthenics_care/account/email/confirm?token=the-change-token', undefined, false
    );

    expect(response.status).toBe(200);
    // The new address is the sign-in name now, and it is told.
    expect(notices()).toEqual([{ to: 'new@example.com', template: 'address_changed' }]);

    // The old address was not told, and the record says that it was not: the notice to the
    // new address went out and is written down, and the refusal to the old address is written
    // down as well.
    const rows = auditRows();
    expect(rows).toHaveLength(2);
    expect(rows[0].event_status).toBe('success');
    expect(rows[1].event_status).toBe('warning');
    expect(JSON.parse(rows[1].event_data)).toEqual({
      template: 'address_changed', reason: expect.stringContaining('confirmed'),
    });
  });

  it('tells the account that every session ended', async () => {
    insertUser();
    await insertSession('session-1', 'the-session-token');

    const response = await request('POST', '/api/auth/calisthenics_care/account/sessions/end-all');

    expect(response.status).toBe(200);
    expect(notices()).toEqual([{ to: 'member@example.com', template: 'sessions_ended' }]);
  });

  it('says nothing when the account was not signed in', async () => {
    insertUser();

    const response = await request('POST', '/api/auth/calisthenics_care/account/sessions/end-all');

    expect(response.status).toBe(200);
    // There was no device to sign out, so there is nothing to tell about.
    expect(notices()).toEqual([]);
    // The record still says what happened.
    const rows = sqlite
      .prepare(`SELECT event_status, event_data FROM audit_logs
                 WHERE event_type = 'user_logout' ORDER BY rowid`)
      .all() as any[];
    expect(rows).toHaveLength(1);
    expect(JSON.parse(rows[0].event_data)).toEqual({
      actor: 'member',
      ended: 0,
      signedInBefore: 0,
      signedInAfter: 0,
      notified: false,
    });
  });

  it('tells the account that the account was deleted, before the rows go', async () => {
    insertUser();
    let statusWhenSent: string | null = null;
    vi.spyOn(emailService, 'sendProjectTemplate').mockImplementation(async () => {
      const row = sqlite.prepare(`SELECT status FROM ${USER_TABLE} WHERE id = 'user-1'`).get() as any;
      statusWhenSent = row ? row.status : null;
    });

    const response = await request('DELETE', '/api/auth/calisthenics_care/account', {});

    expect(response.status).toBe(200);
    expect(notices()).toEqual([{ to: 'member@example.com', template: 'account_deleted' }]);
    // The notice went out while the account was still there.
    expect(statusWhenSent).toBe('active');
    const row = sqlite.prepare(`SELECT status FROM ${USER_TABLE} WHERE id = 'user-1'`).get() as any;
    expect(row.status).toBe('deleted');
  });

  it('tries a notice that fails again, writes every try down and does not fail the account', async () => {
    insertUser();
    vi.spyOn(emailService, 'sendProjectTemplate').mockRejectedValue(new Error('the provider is down'));

    const response = await request('POST', '/api/auth/calisthenics_care/account/password', {
      newPassword: 'StrongPass1',
    });

    // The account flow carries on: the password is set.
    expect(response.status).toBe(200);
    const row = sqlite.prepare(`SELECT password_hash FROM ${USER_TABLE}`).get() as any;
    expect(row.password_hash).toBeTruthy();

    expect(emailService.sendProjectTemplate).toHaveBeenCalledTimes(3);
    const rows = auditRows();
    expect(rows).toHaveLength(3);
    expect(rows.map(row => row.event_status)).toEqual(['failure', 'failure', 'failure']);
    expect(rows.map(row => JSON.parse(row.event_data).attempt)).toEqual([1, 2, 3]);
  });

  it('says nothing to an account whose address is not confirmed, and writes the refusal down', async () => {
    insertUser({ email_verified: 0 });

    const response = await request('POST', '/api/auth/calisthenics_care/account/password', {
      newPassword: 'StrongPass1',
    });

    expect(response.status).toBe(200);
    expect(emailService.sendProjectTemplate).not.toHaveBeenCalled();

    // The member was not told, and the record says that.
    const rows = auditRows();
    expect(rows).toHaveLength(1);
    expect(rows[0].event_status).toBe('warning');
    expect(JSON.parse(rows[0].event_data)).toEqual({
      template: 'password_changed', reason: expect.stringContaining('confirmed'),
    });
  });

  it('writes down the refusal of an account that is gone', async () => {
    insertUser();

    // The account goes.
    const deleted = await request('DELETE', '/api/auth/calisthenics_care/account', {});
    expect(deleted.status).toBe(200);

    // A notice for that account has nobody to go to now.
    const sentBefore = (emailService.sendProjectTemplate as any).mock.calls.length;
    const result = await accountEventEmailService.sendAccountEventEmail(env, {
      projectId: 'calisthenics_care',
      userId: 'user-1',
      to: 'member@example.com',
      template: 'sessions_ended',
    });

    expect(result.sent).toBe(false);
    expect(result.error).toContain('account');
    // Nothing went out for the gone account.
    expect((emailService.sendProjectTemplate as any).mock.calls.length).toBe(sentBefore);

    const rows = auditRows().filter(row => row.event_status === 'warning');
    expect(rows).toHaveLength(1);
    expect(JSON.parse(rows[0].event_data)).toEqual({
      template: 'sessions_ended', reason: expect.stringContaining('account'),
    });
  });

  it('tells the account that every session ended when the password change ends them all', async () => {
    insertUser();
    await insertSession('session-1', 'the-other-token');

    const response = await request('POST', '/api/auth/calisthenics_care/account/password', {
      newPassword: 'StrongPass1',
    });

    expect(response.status).toBe(200);
    expect(notices()).toEqual([
      { to: 'member@example.com', template: 'password_changed' },
      { to: 'member@example.com', template: 'sessions_ended' },
    ]);
    const row = sqlite.prepare(`SELECT revoked FROM refresh_tokens WHERE id = 'session-1'`).get() as any;
    expect(row.revoked).toBe(1);
  });

  it('tells the account only about the password when its own session is kept', async () => {
    insertUser();
    await insertSession('session-1', 'the-keep-token');

    const response = await request('POST', '/api/auth/calisthenics_care/account/password', {
      newPassword: 'StrongPass1',
      keepSessionToken: 'the-keep-token',
    });

    expect(response.status).toBe(200);
    expect(notices()).toEqual([{ to: 'member@example.com', template: 'password_changed' }]);
    const row = sqlite.prepare(`SELECT revoked FROM refresh_tokens WHERE id = 'session-1'`).get() as any;
    expect(row.revoked).toBe(0);
  });
});
