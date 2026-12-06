import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import app from '../../src/index';
import { emailService } from '../../src/services/email-service';
import { hashToken } from '../../src/utils/crypto';
import type { Env } from '../../src/types';

/**
 * The account administration of the service, over the real service and a real SQLite database built from
 * the migrations. Only the mail is mocked.
 *
 * The console acts on one account through the API service with a token of its own, not with the browser's
 * session. The token belongs to the project in the path.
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

const PROJECT = 'calisthenics_care';
const USER_TABLE = `${PROJECT}_users`;
const SERVICE_TOKEN = 'the-service-token-of-the-project';
const OTHER_PROJECT_TOKEN = 'the-service-token-of-another-project';
const PASSWORD_HASH = 'a-password-hash-that-must-never-be-answered';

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

describe('The service acts on one account', () => {
  let sqlite: DatabaseSync;
  let env: Env;

  const request = (
    method: string,
    path: string,
    body?: any,
    token: string | null = SERVICE_TOKEN
  ) => {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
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
       VALUES ('user-1', 'member@example.com', 1, ?, 'Member', 'active')`
    ).run(PASSWORD_HASH);
    for (const [column, value] of Object.entries(overrides)) {
      sqlite.prepare(`UPDATE ${USER_TABLE} SET ${column} = ? WHERE id = 'user-1'`).run(value);
    }
  };

  /** A session of the member, on a device, still signed in. */
  const insertSession = async (id: string, token: string) => {
    sqlite.prepare(
      `INSERT INTO refresh_tokens
       (id, project_id, user_id, token_hash, device_name, user_agent, ip_address, expires_at, revoked, created_at, last_used_at)
       VALUES (?, '${PROJECT}', 'user-1', ?, 'Member iPhone', 'fixture-agent', '127.0.0.1', ?, 0, '2026-01-01 00:00:00', '2026-01-02 00:00:00')`
    ).run(id, await hashToken(token), new Date(Date.now() + 86400000).toISOString());
  };

  const userRow = () =>
    sqlite.prepare(`SELECT * FROM ${USER_TABLE} WHERE id = 'user-1'`).get() as any;

  const serviceRows = () =>
    sqlite
      .prepare(
        `SELECT event_type, event_status, user_id, event_data FROM audit_logs
         WHERE event_type = 'admin_action' ORDER BY rowid`
      )
      .all() as any[];

  beforeEach(() => {
    sqlite = new DatabaseSync(':memory:');
    for (const file of readdirSync('migrations').filter(name => name.endsWith('.sql')).sort()) {
      sqlite.exec(readFileSync(join('migrations', file), 'utf8'));
    }
    sqlite.exec(USER_TABLE_DDL);
    sqlite.exec(
      `INSERT INTO projects (id, name, jwt_secret, user_table_name, site_url)
       VALUES ('${PROJECT}', 'Calisthenics Care', 'fixture-jwt', '${USER_TABLE}', 'https://health.sharpthought.app')`
    );
    env = {
      DB: d1(sqlite),
      EMAIL_CONFIRMATION_BASE_URL: 'https://health.sharpthought.app',
      SERVICE_TOKENS: JSON.stringify({ [PROJECT]: SERVICE_TOKEN, other_project: OTHER_PROJECT_TOKEN }),
    } as unknown as Env;
    vi.spyOn(emailService, 'sendConfirmationEmail').mockResolvedValue(undefined);
    vi.spyOn(emailService, 'sendProjectTemplate').mockResolvedValue(undefined);
  });

  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); sqlite.close(); });

  it('suspends an account and writes the action down', async () => {
    insertUser();

    const response = await request('PATCH', `/api/auth/${PROJECT}/service/users/user-1/status`, {
      status: 'suspended',
      reason: 'the reason of the owner',
    });

    expect(response.status).toBe(200);
    expect(userRow().status).toBe('suspended');

    const rows = serviceRows();
    expect(rows).toHaveLength(1);
    expect(rows[0].user_id).toBe('user-1');
    expect(JSON.parse(rows[0].event_data)).toMatchObject({
      action: 'user_status_changed',
      actor: 'service',
      projectId: PROJECT,
      reason: 'the reason of the owner',
    });
  });

  it('restores an account', async () => {
    insertUser({ status: 'suspended' });

    const response = await request('PATCH', `/api/auth/${PROJECT}/service/users/user-1/status`, {
      status: 'active',
      reason: '',
    });

    expect(response.status).toBe(200);
    expect(userRow().status).toBe('active');
    // An empty reason is a reason: it is recorded as it is, and it is not a refusal.
    expect(JSON.parse(serviceRows()[0].event_data).reason).toBe('');
  });

  it('ends every session of an account and writes the action down', async () => {
    insertUser();
    await insertSession('session-1', 'the-session-token');

    const response = await request('POST', `/api/auth/${PROJECT}/service/users/user-1/sessions/end-all`, {});

    expect(response.status).toBe(200);
    const session = sqlite.prepare('SELECT revoked FROM refresh_tokens WHERE id = ?').get('session-1') as any;
    expect(session.revoked).toBe(1);

    const rows = serviceRows();
    expect(rows).toHaveLength(1);
    expect(JSON.parse(rows[0].event_data)).toMatchObject({
      action: 'sessions_ended',
      actor: 'service',
      projectId: PROJECT,
    });
  });

  it('sends the confirmation again and writes the action down', async () => {
    insertUser({ email_verified: 0 });

    const response = await request('POST', `/api/auth/${PROJECT}/service/users/user-1/resend-verification`, {});

    expect(response.status).toBe(200);
    expect(emailService.sendConfirmationEmail).toHaveBeenCalledOnce();

    const rows = serviceRows();
    expect(rows).toHaveLength(1);
    expect(JSON.parse(rows[0].event_data)).toMatchObject({
      action: 'verification_resent',
      actor: 'service',
      projectId: PROJECT,
    });
  });

  it('deletes an account and writes the action down', async () => {
    insertUser();

    const response = await request('DELETE', `/api/auth/${PROJECT}/service/users/user-1`);

    expect(response.status).toBe(200);
    // The record that the account existed stays, without the name, the address and the password.
    const row = userRow();
    expect(row.status).toBe('deleted');
    expect(row.display_name).toBeNull();
    expect(row.password_hash).toBeNull();
    expect(row.email).not.toContain('member@example.com');
    // The account was told before its rows went.
    expect(emailService.sendProjectTemplate).toHaveBeenCalledWith(
      env, 'member@example.com', PROJECT, 'account_deleted', {}
    );

    const rows = serviceRows();
    expect(rows).toHaveLength(1);
    expect(JSON.parse(rows[0].event_data)).toMatchObject({
      action: 'account_deleted',
      actor: 'service',
      projectId: PROJECT,
    });
  });

  it('refuses the token of another project and does nothing', async () => {
    insertUser();

    const response = await request(
      'PATCH',
      `/api/auth/${PROJECT}/service/users/user-1/status`,
      { status: 'suspended', reason: 'the reason of the owner' },
      OTHER_PROJECT_TOKEN
    );

    expect(response.status).toBe(401);
    expect(userRow().status).toBe('active');
    expect(serviceRows()).toHaveLength(0);
  });

  it('refuses a call with no token and does nothing', async () => {
    insertUser();

    const response = await request(
      'PATCH',
      `/api/auth/${PROJECT}/service/users/user-1/status`,
      { status: 'suspended', reason: 'the reason of the owner' },
      null
    );

    expect(response.status).toBe(401);
    expect(userRow().status).toBe('active');
    expect(serviceRows()).toHaveLength(0);
  });

  it('answers that the service is not there when the tokens are not configured', async () => {
    insertUser();
    env = { ...env, SERVICE_TOKENS: undefined } as unknown as Env;

    const response = await request('PATCH', `/api/auth/${PROJECT}/service/users/user-1/status`, {
      status: 'suspended',
      reason: 'the reason of the owner',
    });

    expect(response.status).toBe(503);
    expect(userRow().status).toBe('active');
  });

  it('refuses a body that is not a status', async () => {
    insertUser();

    for (const body of [{ status: 'deleted' }, { status: 'active' }, { reason: 'no status' }]) {
      const response = await request('PATCH', `/api/auth/${PROJECT}/service/users/user-1/status`, body);
      expect(response.status, JSON.stringify(body)).toBe(400);
    }

    expect(userRow().status).toBe('active');
  });

  it('refuses a reason that is not a string', async () => {
    insertUser();

    const response = await request('PATCH', `/api/auth/${PROJECT}/service/users/user-1/status`, {
      status: 'suspended',
      reason: 42,
    });

    expect(response.status).toBe(400);
    expect(userRow().status).toBe('active');
  });

  it('ignores the fields it does not know', async () => {
    insertUser();

    const response = await request('PATCH', `/api/auth/${PROJECT}/service/users/user-1/status`, {
      status: 'suspended',
      reason: 'the reason of the owner',
      somethingElse: 'from the console',
    });

    expect(response.status).toBe(200);
    expect(userRow().status).toBe('suspended');
  });

  it('answers that there is no such account', async () => {
    insertUser();

    const missing = await request('POST', `/api/auth/${PROJECT}/service/users/user-2/sessions/end-all`, {});
    expect(missing.status).toBe(404);

    const gone = await request('POST', `/api/auth/${PROJECT}/service/users/user-1/sessions/end-all`, {});
    expect(gone.status).toBe(200);

    sqlite.prepare(`UPDATE ${USER_TABLE} SET status = 'deleted' WHERE id = 'user-1'`).run();
    const deleted = await request('DELETE', `/api/auth/${PROJECT}/service/users/user-1`);
    expect(deleted.status).toBe(404);
  });

  it('never answers with a password, a hash or a token', async () => {
    insertUser({ email_verified: 0 });
    await insertSession('session-1', 'the-session-token');

    const answers = [
      await request('PATCH', `/api/auth/${PROJECT}/service/users/user-1/status`, {
        status: 'suspended', reason: 'the reason of the owner',
      }),
      await request('POST', `/api/auth/${PROJECT}/service/users/user-1/sessions/end-all`, {}),
      await request('POST', `/api/auth/${PROJECT}/service/users/user-1/resend-verification`, {}),
      await request('DELETE', `/api/auth/${PROJECT}/service/users/user-1`),
    ];

    for (const answer of answers) {
      const body = await answer.text();
      expect(body).not.toContain(PASSWORD_HASH);
      expect(body).not.toContain(SERVICE_TOKEN);
      expect(body).not.toContain('the-session-token');
      expect(body).not.toMatch(/passwordHash|password_hash|tokenHash|token_hash/i);
    }
  });
});
