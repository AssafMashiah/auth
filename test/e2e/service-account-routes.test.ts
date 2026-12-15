import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import app from '../../src/index';
import { emailService } from '../../src/services/email-service';
import { auditService } from '../../src/services/audit-service';
import { providerIdentityService } from '../../src/services/provider-identity-service';
import { hashToken } from '../../src/utils/crypto';
import type { Env } from '../../src/types';

/**
 * The account administration of the service, over the real service and a real SQLite database built from
 * the migrations. Only the mail is mocked.
 *
 * The console acts on one account through the API service with a token of its own, not with the browser's
 * session. The token belongs to the project in the path.
 */

/**
 * Every statement the service sent to the database, with what it bound to it.
 *
 * The test holds the SQL of the service to what D1 accepts.
 */
let prepared: { sql: string; params: SQLInputValue[] }[] = [];

/** The limit D1 puts on the pattern of a LIKE or a GLOB. */
const MAX_PATTERN_BYTES = 50;

/**
 * The patterns of a statement: the ones written in it and the ones bound into it.
 *
 * Only a statement that uses LIKE or GLOB has patterns: a bound value of any other statement is
 * a value and not a pattern.
 */
const patternsOf = (statement: { sql: string; params: SQLInputValue[] }) => {
  if (!/\b(?:like|glob)\b/i.test(statement.sql)) return [];
  const patterns: string[] = [];
  for (const match of statement.sql.matchAll(/\b(?:like|glob)\s+'([^']*)'/gi)) patterns.push(match[1]);
  for (const param of statement.params) {
    if (typeof param === 'string' && /[%_]/.test(param)) patterns.push(param);
  }
  return patterns;
};

/**
 * Refuse a pattern that is too long, the way D1 refuses it.
 *
 * The SQLite of the tests has a limit of 50,000 bytes, so a pattern that D1 refuses would work
 * here and the tests would not see the failure it causes.
 */
const refuseBigPatterns = (sql: string, params: SQLInputValue[]) => {
  for (const pattern of patternsOf({ sql, params })) {
    if (Buffer.byteLength(pattern, 'utf8') > MAX_PATTERN_BYTES) {
      throw new Error('LIKE or GLOB pattern too complex');
    }
  }
};

/**
 * The part of a statement that says which rows it wants.
 */
const whereOf = (sql: string) => {
  const at = sql.toLowerCase().indexOf(' where ');
  return at === -1 ? '' : sql.slice(at);
};

function d1(sqlite: DatabaseSync) {
  return {
    prepare(sql: string) {
      const statement = sqlite.prepare(sql);
      let params: SQLInputValue[] = [];
      return {
        bind(...values: SQLInputValue[]) {
          params = values;
          prepared.push({ sql, params: values });
          refuseBigPatterns(sql, values);
          return this;
        },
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

  /**
   * Every value of every row of every table of the service.
   *
   * This is how a test asks "is anything of this account left anywhere?", without a list of the
   * places it could be.
   */
  const everyValue = () => {
    const tables = sqlite
      .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`)
      .all() as any[];
    const values: { table: string; value: string }[] = [];
    for (const { name } of tables) {
      const rows = sqlite.prepare(`SELECT * FROM ${name}`).all() as any[];
      for (const row of rows) {
        for (const value of Object.values(row)) {
          if (value === null || value === undefined) continue;
          values.push({ table: name, value: String(value) });
        }
      }
    }
    return values;
  };

  const serviceRows = () =>
    sqlite
      .prepare(
        `SELECT event_type, event_status, user_id, event_data FROM audit_logs
         WHERE event_type = 'admin_action' ORDER BY rowid`
      )
      .all() as any[];

  beforeEach(() => {
    prepared = [];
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


  it('writes one row when the change breaks after the account changed', async () => {
    insertUser();
    vi.spyOn(providerIdentityService, 'list').mockRejectedValue(new Error('the identities are not readable'));

    const response = await request('PATCH', `/api/auth/${PROJECT}/service/users/user-1/status`, {
      status: 'suspended',
      reason: 'the reason of the owner',
    });

    // The call failed, and it is recorded once: the change is not written down twice.
    expect(response.status).toBe(500);
    const rows = serviceRows();
    expect(rows).toHaveLength(1);
    expect(rows[0].event_status).toBe('failure');
  });

  it('keeps the reason of the console on the row of a refused call', async () => {
    insertUser();

    const response = await request('PATCH', `/api/auth/${PROJECT}/service/users/user-2/status`, {
      status: 'suspended',
      reason: 'the reason of the owner',
    });

    expect(response.status).toBe(404);
    const rows = serviceRows();
    expect(rows).toHaveLength(1);
    expect(JSON.parse(rows[0].event_data)).toMatchObject({
      action: 'user_status_changed',
      actor: 'service',
      projectId: PROJECT,
      reason: 'the reason of the owner',
    });
  });

  it('keeps an empty reason as it is on the row of a refused call', async () => {
    insertUser();

    const response = await request('PATCH', `/api/auth/${PROJECT}/service/users/user-2/status`, {
      status: 'suspended',
      reason: '',
    });

    expect(response.status).toBe(404);
    const rows = serviceRows();
    expect(rows).toHaveLength(1);
    expect(JSON.parse(rows[0].event_data).reason).toBe('');
  });

  it('keeps the answer the same when the record cannot be written', async () => {
    insertUser();
    const original = auditService.logEvent.bind(auditService);
    vi.spyOn(auditService, 'logEvent').mockImplementation(async (env: any, data: any) => {
      if (data.eventType === 'admin_action') throw new Error('the audit table is down');
      return original(env, data);
    });
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});

    // The action happened: the account is gone, and the answer says so.
    const deleted = await request('DELETE', `/api/auth/${PROJECT}/service/users/user-1`);
    expect(deleted.status).toBe(200);
    expect(userRow().status).toBe('deleted');

    // A refusal stays a refusal: the console reads a 404 as a refusal and not as an outage.
    const missing = await request('PATCH', `/api/auth/${PROJECT}/service/users/user-2/status`, {
      status: 'suspended',
      reason: 'the reason of the owner',
    });
    expect(missing.status).toBe(404);

    // The failure of the record is written down in the log of the Worker.
    expect(logged).toHaveBeenCalled();
  });

  it('leaves no address behind in the rows the confirmation wrote', async () => {
    insertUser({ email_verified: 0 });

    const sent = await request('POST', `/api/auth/${PROJECT}/service/users/user-1/resend-verification`, {});
    expect(sent.status).toBe(200);

    // The call wrote rows of its own: the token that was made, and the resend.
    const before = sqlite
      .prepare(`SELECT COUNT(*) AS count FROM audit_logs WHERE event_type = 'email_confirmation_requested'`)
      .get() as any;
    expect(before.count).toBeGreaterThanOrEqual(2);

    const deleted = await request('DELETE', `/api/auth/${PROJECT}/service/users/user-1`);
    expect(deleted.status).toBe(200);

    // Every row the call wrote is still there, and none of them holds the address.
    const rows = sqlite
      .prepare(`SELECT user_id, event_data FROM audit_logs
                WHERE event_type = 'email_confirmation_requested' ORDER BY rowid`)
      .all() as any[];
    expect(rows).toHaveLength(before.count);
    for (const row of rows) {
      expect(row.user_id).toBe('user-1');
      expect(row.event_data).not.toContain('member@example.com');
    }
  });

  it('writes no address in the row of the resend that failed', async () => {
    insertUser({ email_verified: 0 });
    vi.spyOn(emailService, 'sendConfirmationEmail').mockRejectedValue(
      new Error('the provider refused member@example.com')
    );

    const response = await request('POST', `/api/auth/${PROJECT}/service/users/user-1/resend-verification`, {});

    expect(response.status).toBe(500);
    const rows = sqlite
      .prepare(`SELECT event_status, event_data FROM audit_logs WHERE event_type = 'email_confirmation_requested'`)
      .all() as any[];
    // The row of the resend itself is the one this task owns: the mail layer may quote the
    // address it refused, and the record may not. The row the confirmation wrote is the
    // confirmation's own business.
    const failure = rows.find(row => row.event_status === 'failure');
    expect(failure).toBeTruthy();
    expect(JSON.parse(failure.event_data).action).toBe('resend');
    expect(failure.event_data).not.toContain('member@example.com');
  });

  it('deletes the account even when the row of the deletion cannot be written', async () => {
    insertUser();
    const original = auditService.logEvent.bind(auditService);
    vi.spyOn(auditService, 'logEvent').mockImplementation(async (env: any, data: any) => {
      if (data.eventType === 'user_deleted') throw new Error('the audit table is down');
      return original(env, data);
    });
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});

    const response = await request('DELETE', `/api/auth/${PROJECT}/service/users/user-1`);

    // The account is gone, and the answer says so: the console is not told that the service is down.
    expect(response.status).toBe(200);
    expect(userRow().status).toBe('deleted');
    expect(logged).toHaveBeenCalled();
  });

  it('deletes the account even when the row of the grant at Apple cannot be written', async () => {
    insertUser();
    sqlite.prepare(
      `INSERT INTO provider_identities
       (id, project_id, user_id, provider, provider_user_id, raw_user_data, email, email_verified, linked_at)
       VALUES ('identity-1', ?, 'user-1', 'apple', 'apple-subject-1', NULL, 'member@example.com', 1, '2026-01-01 00:00:00')`
    ).run(PROJECT);
    const original = auditService.logEvent.bind(auditService);
    vi.spyOn(auditService, 'logEvent').mockImplementation(async (env: any, data: any) => {
      if (data.eventType === 'apple_grant_ended' || data.eventType === 'apple_grant_not_ended') {
        throw new Error('the audit table is down');
      }
      return original(env, data);
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});

    const response = await request('DELETE', `/api/auth/${PROJECT}/service/users/user-1`);

    // The deletion is not left half done: the account is gone, not half of it.
    expect(response.status).toBe(200);
    const row = userRow();
    expect(row.status).toBe('deleted');
    expect(row.email).not.toBe('member@example.com');
    expect(row.display_name).toBeNull();
    const identities = sqlite.prepare(`SELECT provider FROM provider_identities`).all() as any[];
    expect(identities).toHaveLength(0);
  });

  it('leaves no name, address or connected identity behind', async () => {
    insertUser({
      email: 'amos@example.com',
      display_name: 'Amos Avraham',
      phone: '+972500001111',
      avatar_url: 'https://cdn.invalid/amos.png',
    });
    // The ways in of the account: the identity of a provider and the grant at Apple.
    sqlite.prepare(
      `INSERT INTO provider_identities
       (id, project_id, user_id, provider, provider_user_id, raw_user_data, email, email_verified, linked_at)
       VALUES ('identity-1', ?, 'user-1', 'apple', 'apple-subject-amos', '{"name":"Amos Avraham"}', 'amos@example.com', 1, '2026-01-01 00:00:00')`
    ).run(PROJECT);
    sqlite.prepare(
      `INSERT INTO apple_grants
       (id, project_id, user_id, provider_sub, refresh_token, client_id, created_at, ended_at, status, detail)
       VALUES ('grant-1', ?, 'user-1', 'apple-subject-amos', 'the-encrypted-token', 'com.example.app', '2026-01-01 00:00:00', NULL, 'open', NULL)`
    ).run(PROJECT);
    await insertSession('session-1', 'the-session-token');
    // The history of the account: the attempts, the rows of the audit log and the links it was sent.
    sqlite.prepare(
      `INSERT INTO auth_attempts (id, project_id, attempt_type, email, ip_address, success, user_id, created_at)
       VALUES ('attempt-1', ?, 'login', 'amos@example.com', '127.0.0.1', 0, 'user-1', '2026-01-01 00:00:00')`
    ).run(PROJECT);
    sqlite.prepare(
      `INSERT INTO audit_logs (id, project_id, event_type, event_status, user_id, event_data, created_at)
       VALUES ('audit-1', ?, 'user_login', 'success', 'user-1', '{"email":"amos@example.com","method":"password"}', '2026-01-01 00:00:00')`
    ).run(PROJECT);
    sqlite.prepare(
      `INSERT INTO one_time_tokens
       (id, project_id, user_id, email, token_hash, token_type, expires_at, used_at, created_at, attempts)
       VALUES ('token-1', ?, 'user-1', 'amos@example.com', 'the-hash', 'confirmation', 9999999999, NULL, 1, 0)`
    ).run(PROJECT);
    sqlite.prepare(
      `INSERT INTO password_reset_tokens (id, user_id, project_id, email, token_hash, created_at, expires_at)
       VALUES ('reset-1', 'user-1', ?, 'amos@example.com', 'the-hash', 1, 9999999999)`
    ).run(PROJECT);
    // Rows nobody wrote under the account: the service wrote the address down without saying
    // whose it was.
    sqlite.prepare(
      `INSERT INTO audit_logs (id, project_id, event_type, event_status, user_id, event_data, created_at)
       VALUES ('audit-unattributed', ?, 'password_reset_requested', 'failure', NULL, '{"email":"amos@example.com","error":"the mail layer refused"}', '2026-01-01 00:00:00')`
    ).run(PROJECT);
    sqlite.prepare(
      `INSERT INTO auth_attempts (id, project_id, attempt_type, email, ip_address, success, user_id, created_at)
       VALUES ('attempt-unattributed', ?, 'login', 'amos@example.com', '127.0.0.1', 0, NULL, '2026-01-01 00:00:00')`
    ).run(PROJECT);
    sqlite.prepare(
      `INSERT INTO one_time_tokens (id, project_id, user_id, email, token_hash, token_type, expires_at, used_at, created_at, attempts)
       VALUES ('token-unattributed', ?, NULL, 'amos@example.com', 'the-hash', 'confirmation', 9999999999, NULL, 1, 0)`
    ).run(PROJECT);

    const response = await request('DELETE', `/api/auth/${PROJECT}/service/users/user-1`);

    expect(response.status).toBe(200);

    // Nothing of the account is left anywhere in the service.
    const secrets = [
      'amos@example.com',
      'Amos Avraham',
      '+972500001111',
      'https://cdn.invalid/amos.png',
      'apple-subject-amos',
      'the-encrypted-token',
    ];
    for (const { table, value } of everyValue()) {
      for (const secret of secrets) {
        expect(value.includes(secret), `${table} still holds ${secret}`).toBe(false);
      }
    }

    // The record that the account existed stays.
    const row = userRow();
    expect(row).toBeTruthy();
    expect(row.status).toBe('deleted');
    const audits = sqlite
      .prepare(`SELECT COUNT(*) AS count FROM audit_logs WHERE user_id = 'user-1'`)
      .get() as any;
    expect(audits.count).toBeGreaterThan(0);
  });
  it('leaves no address behind in the rows nobody wrote under the account', async () => {
    insertUser();
    // The service wrote the address down without saying whose it was: the row of a request that
    // failed before the account was known.
    sqlite.prepare(
      `INSERT INTO audit_logs (id, project_id, event_type, event_status, user_id, event_data, created_at)
       VALUES ('audit-unattributed', ?, 'password_reset_requested', 'failure', NULL, '{"email":"member@example.com","error":"the mail layer refused"}', '2026-01-01 00:00:00')`
    ).run(PROJECT);
    sqlite.prepare(
      `INSERT INTO auth_attempts (id, project_id, attempt_type, email, ip_address, success, user_id, created_at)
       VALUES ('attempt-unattributed', ?, 'login', 'member@example.com', '127.0.0.1', 0, NULL, '2026-01-01 00:00:00')`
    ).run(PROJECT);
    sqlite.prepare(
      `INSERT INTO one_time_tokens (id, project_id, user_id, email, token_hash, token_type, expires_at, used_at, created_at, attempts)
       VALUES ('token-unattributed', ?, NULL, 'member@example.com', 'the-hash', 'confirmation', 9999999999, NULL, 1, 0)`
    ).run(PROJECT);

    const response = await request('DELETE', `/api/auth/${PROJECT}/service/users/user-1`);

    expect(response.status).toBe(200);

    const row = sqlite
      .prepare(`SELECT event_data FROM audit_logs WHERE id = 'audit-unattributed'`)
      .get() as any;
    expect(row.event_data).not.toContain('member@example.com');
    const attempt = sqlite
      .prepare(`SELECT email FROM auth_attempts WHERE id = 'attempt-unattributed'`)
      .get() as any;
    expect(attempt.email).toBeNull();
    const token = sqlite
      .prepare(`SELECT id FROM one_time_tokens WHERE id = 'token-unattributed'`)
      .get();
    expect(token).toBeUndefined();
  });

  it('leaves the rows of another account alone when the reason of the owner holds an address', async () => {
    insertUser();
    // Another member of the same project, with an attempt and a link of their own.
    sqlite.prepare(
      `INSERT INTO auth_attempts (id, project_id, attempt_type, email, ip_address, success, user_id, created_at)
       VALUES ('attempt-other', ?, 'login', 'other@example.com', '127.0.0.1', 0, 'user-2', '2026-01-01 00:00:00')`
    ).run(PROJECT);
    sqlite.prepare(
      `INSERT INTO one_time_tokens (id, project_id, user_id, email, token_hash, token_type, expires_at, used_at, created_at, attempts)
       VALUES ('token-other', ?, 'user-2', 'other@example.com', 'the-hash', 'recovery', 9999999999, NULL, 1, 0)`
    ).run(PROJECT);

    // The owner of the console wrote an address into the reason of the call. The reason is free
    // text: it says nothing about whose account the address is.
    const suspended = await request('PATCH', `/api/auth/${PROJECT}/service/users/user-1/status`, {
      status: 'suspended',
      reason: 'the reason of the owner: other@example.com',
    });
    expect(suspended.status).toBe(200);

    const response = await request('DELETE', `/api/auth/${PROJECT}/service/users/user-1`);
    expect(response.status).toBe(200);

    // The rows of the other account are untouched: the address of a free text reason is not the
    // address of this account.
    const attempt = sqlite
      .prepare(`SELECT email FROM auth_attempts WHERE id = 'attempt-other'`)
      .get() as any;
    expect(attempt.email).toBe('other@example.com');
    const token = sqlite.prepare(`SELECT id FROM one_time_tokens WHERE id = 'token-other'`).get();
    expect(token).toBeTruthy();
  });

  it('takes the address of the account out of the rows that spell it in another case', async () => {
    insertUser();
    sqlite.prepare(
      `INSERT INTO auth_attempts (id, project_id, attempt_type, email, ip_address, success, user_id, created_at)
       VALUES ('attempt-loud', ?, 'login', 'MEMBER@EXAMPLE.COM', '127.0.0.1', 0, NULL, '2026-01-01 00:00:00')`
    ).run(PROJECT);
    sqlite.prepare(
      `INSERT INTO one_time_tokens (id, project_id, user_id, email, token_hash, token_type, expires_at, used_at, created_at, attempts)
       VALUES ('token-loud', ?, NULL, 'MEMBER@EXAMPLE.COM', 'the-hash', 'recovery', 9999999999, NULL, 1, 0)`
    ).run(PROJECT);

    const response = await request('DELETE', `/api/auth/${PROJECT}/service/users/user-1`);

    expect(response.status).toBe(200);
    const attempt = sqlite
      .prepare(`SELECT email FROM auth_attempts WHERE id = 'attempt-loud'`)
      .get() as any;
    expect(attempt.email).toBeNull();
    const token = sqlite.prepare(`SELECT id FROM one_time_tokens WHERE id = 'token-loud'`).get();
    expect(token).toBeUndefined();
  });

  it('deletes the account even when the scrub breaks, and says the scrub did not complete', async () => {
    insertUser();
    sqlite.prepare(
      `INSERT INTO audit_logs (id, project_id, event_type, event_status, user_id, event_data, created_at)
       VALUES ('audit-1', ?, 'user_login', 'success', 'user-1', '{"email":"member@example.com","method":"password"}', '2026-01-01 00:00:00')`
    ).run(PROJECT);
    sqlite.prepare(
      `INSERT INTO auth_attempts (id, project_id, attempt_type, email, ip_address, success, user_id, created_at)
       VALUES ('attempt-1', ?, 'login', 'member@example.com', '127.0.0.1', 0, 'user-1', '2026-01-01 00:00:00')`
    ).run(PROJECT);
    // One statement of the scrub cannot be written: the attempts of the service are closed.
    sqlite.exec(
      `CREATE TRIGGER attempts_are_closed BEFORE UPDATE ON auth_attempts
       BEGIN SELECT RAISE(ABORT, 'the attempts are not writable'); END;`
    );
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});

    const response = await request('DELETE', `/api/auth/${PROJECT}/service/users/user-1`);

    // The account is gone, and the answer says so: the console is not told that the service is
    // down.
    expect(response.status).toBe(200);
    const row = userRow();
    expect(row.status).toBe('deleted');
    expect(row.email).not.toContain('member@example.com');

    // The record says the scrub did not complete: it is never quiet.
    const deleted = sqlite
      .prepare(`SELECT event_status, event_data FROM audit_logs WHERE event_type = 'user_deleted'`)
      .get() as any;
    expect(deleted).toBeTruthy();
    expect(deleted.event_status).toBe('warning');
    expect(JSON.parse(deleted.event_data).scrub).toBe('incomplete');
    expect(logged).toHaveBeenCalled();

    // The scrub goes as one unit: what it did not finish is still there, and the record says so.
    const audit = sqlite.prepare(`SELECT event_data FROM audit_logs WHERE id = 'audit-1'`).get() as any;
    expect(audit.event_data).toContain('member@example.com');
  });

  it('takes an address of sixty bytes or more out of every table', async () => {
    const address = 'a-long-address-of-a-member-of-the-calisthenics-care-program@example.com';
    expect(Buffer.byteLength(address, 'utf8')).toBeGreaterThanOrEqual(60);
    insertUser({ email: address });
    // The history of the account, and the rows nobody wrote under it.
    sqlite.prepare(
      `INSERT INTO audit_logs (id, project_id, event_type, event_status, user_id, event_data, created_at)
       VALUES ('audit-1', ?, 'user_login', 'success', 'user-1', ?, '2026-01-01 00:00:00')`
    ).run(PROJECT, JSON.stringify({ email: address, method: 'password' }));
    sqlite.prepare(
      `INSERT INTO audit_logs (id, project_id, event_type, event_status, user_id, event_data, created_at)
       VALUES ('audit-unattributed', ?, 'password_reset_requested', 'failure', NULL, ?, '2026-01-01 00:00:00')`
    ).run(PROJECT, JSON.stringify({ email: address, error: 'the mail layer refused' }));
    sqlite.prepare(
      `INSERT INTO auth_attempts (id, project_id, attempt_type, email, ip_address, success, user_id, created_at)
       VALUES ('attempt-1', ?, 'login', ?, '127.0.0.1', 0, 'user-1', '2026-01-01 00:00:00')`
    ).run(PROJECT, address);
    sqlite.prepare(
      `INSERT INTO auth_attempts (id, project_id, attempt_type, email, ip_address, success, user_id, created_at)
       VALUES ('attempt-unattributed', ?, 'login', ?, '127.0.0.1', 0, NULL, '2026-01-01 00:00:00')`
    ).run(PROJECT, address);
    sqlite.prepare(
      `INSERT INTO one_time_tokens (id, project_id, user_id, email, token_hash, token_type, expires_at, used_at, created_at, attempts)
       VALUES ('token-unattributed', ?, NULL, ?, 'the-hash', 'confirmation', 9999999999, NULL, 1, 0)`
    ).run(PROJECT, address);
    sqlite.prepare(
      `INSERT INTO password_reset_tokens (id, user_id, project_id, email, token_hash, created_at, expires_at)
       VALUES ('reset-1', 'user-1', ?, ?, 'the-hash', 1, 9999999999)`
    ).run(PROJECT, address);

    const response = await request('DELETE', `/api/auth/${PROJECT}/service/users/user-1`);

    expect(response.status).toBe(200);

    // Nothing of the account is left anywhere in the service.
    for (const { table, value } of everyValue()) {
      expect(value.includes(address), `${table} still holds the address`).toBe(false);
    }
  });

  it('looks for the rows that hold the address without building a pattern out of it', async () => {
    const address = 'a-long-address-of-a-member-of-the-calisthenics-care-program@example.com';
    insertUser({ email: address });
    sqlite.prepare(
      `INSERT INTO audit_logs (id, project_id, event_type, event_status, user_id, event_data, created_at)
       VALUES ('audit-1', ?, 'user_login', 'success', 'user-1', ?, '2026-01-01 00:00:00')`
    ).run(PROJECT, JSON.stringify({ email: address, method: 'password' }));

    const response = await request('DELETE', `/api/auth/${PROJECT}/service/users/user-1`);

    expect(response.status).toBe(200);

    // The statement that looks for the rows of the project that may hold the address.
    const shortlist = prepared.filter(
      statement =>
        /from "audit_logs"/i.test(statement.sql) && /event_data/i.test(whereOf(statement.sql))
    );
    expect(shortlist.length).toBeGreaterThan(0);

    for (const statement of shortlist) {
      // No pattern of it is longer than D1 accepts, and none of them is built out of the address.
      for (const pattern of patternsOf(statement)) {
        expect(Buffer.byteLength(pattern, 'utf8')).toBeLessThanOrEqual(MAX_PATTERN_BYTES);
        expect(pattern).not.toContain(address);
      }
      // And nothing it binds holds the address either.
      for (const param of statement.params) {
        expect(String(param)).not.toContain(address);
      }
    }
  });

  it('takes an address with letters outside ASCII out of the rows that spell it in another case', async () => {
    insertUser({ email: 'müller@example.com' });
    // The service wrote the address down without saying whose it was, in another case.
    sqlite.prepare(
      `INSERT INTO audit_logs (id, project_id, event_type, event_status, user_id, event_data, created_at)
       VALUES ('audit-unattributed', ?, 'password_reset_requested', 'failure', NULL, '{"email":"MÜLLER@EXAMPLE.COM","error":"the mail layer refused"}', '2026-01-01 00:00:00')`
    ).run(PROJECT);
    sqlite.prepare(
      `INSERT INTO auth_attempts (id, project_id, attempt_type, email, ip_address, success, user_id, created_at)
       VALUES ('attempt-unattributed', ?, 'login', 'MÜLLER@EXAMPLE.COM', '127.0.0.1', 0, NULL, '2026-01-01 00:00:00')`
    ).run(PROJECT);
    sqlite.prepare(
      `INSERT INTO one_time_tokens (id, project_id, user_id, email, token_hash, token_type, expires_at, used_at, created_at, attempts)
       VALUES ('token-unattributed', ?, NULL, 'MÜLLER@EXAMPLE.COM', 'the-hash', 'confirmation', 9999999999, NULL, 1, 0)`
    ).run(PROJECT);

    const response = await request('DELETE', `/api/auth/${PROJECT}/service/users/user-1`);

    expect(response.status).toBe(200);

    const audit = sqlite
      .prepare(`SELECT event_data FROM audit_logs WHERE id = 'audit-unattributed'`)
      .get() as any;
    expect(audit.event_data).not.toContain('MÜLLER@EXAMPLE.COM');
    const attempt = sqlite
      .prepare(`SELECT email FROM auth_attempts WHERE id = 'attempt-unattributed'`)
      .get() as any;
    expect(attempt.email).toBeNull();
    const token = sqlite.prepare(`SELECT id FROM one_time_tokens WHERE id = 'token-unattributed'`).get();
    expect(token).toBeUndefined();
  });

  it('leaves the rows of another account alone, even when they hold the address of the account', async () => {
    insertUser();
    // Another member of the same project, whose row holds the address of the account that goes.
    sqlite.prepare(
      `INSERT INTO audit_logs (id, project_id, event_type, event_status, user_id, event_data, created_at)
       VALUES ('audit-other', ?, 'user_login', 'success', 'user-2', '{"email":"member@example.com","method":"password"}', '2026-01-01 00:00:00')`
    ).run(PROJECT);

    const response = await request('DELETE', `/api/auth/${PROJECT}/service/users/user-1`);

    expect(response.status).toBe(200);

    // The row of the other account is not one word different: it is the same row.
    const row = sqlite
      .prepare(`SELECT event_data FROM audit_logs WHERE id = 'audit-other'`)
      .get() as any;
    expect(row.event_data).toBe('{"email":"member@example.com","method":"password"}');
  });

  it('takes out the address itself and leaves the address that holds it inside alone', async () => {
    insertUser();
    // A row about another address, which only holds the address of the account inside it.
    sqlite.prepare(
      `INSERT INTO audit_logs (id, project_id, event_type, event_status, user_id, event_data, created_at)
       VALUES ('audit-longer', ?, 'password_reset_requested', 'failure', NULL, '{"email":"xmember@example.com"}', '2026-01-01 00:00:00')`
    ).run(PROJECT);
    // A row that holds the address of the account in the middle of a sentence.
    sqlite.prepare(
      `INSERT INTO audit_logs (id, project_id, event_type, event_status, user_id, event_data, created_at)
       VALUES ('audit-sentence', ?, 'password_reset_requested', 'failure', NULL, '{"error":"the mail layer refused member@example.com for you"}', '2026-01-01 00:00:00')`
    ).run(PROJECT);

    const response = await request('DELETE', `/api/auth/${PROJECT}/service/users/user-1`);

    expect(response.status).toBe(200);

    // The other address is another address: a record about it is not mangled.
    const longer = sqlite
      .prepare(`SELECT event_data FROM audit_logs WHERE id = 'audit-longer'`)
      .get() as any;
    expect(longer.event_data).toBe('{"email":"xmember@example.com"}');

    // The address of the account is taken out of the sentence, and nothing else is.
    const sentence = sqlite
      .prepare(`SELECT event_data FROM audit_logs WHERE id = 'audit-sentence'`)
      .get() as any;
    expect(sentence.event_data).toBe('{"error":"the mail layer refused the address for you"}');
  });

  it('takes an address with an apostrophe out of the rows of the account', async () => {
    // The rule of the service accepts an apostrophe in the name of an address.
    insertUser({ email: "o'brien@example.com" });
    sqlite.prepare(
      `INSERT INTO audit_logs (id, project_id, event_type, event_status, user_id, event_data, created_at)
       VALUES ('audit-1', ?, 'user_login', 'success', 'user-1', ?, '2026-01-01 00:00:00')`
    ).run(PROJECT, JSON.stringify({ email: "o'brien@example.com", method: 'password' }));

    const response = await request('DELETE', `/api/auth/${PROJECT}/service/users/user-1`);

    expect(response.status).toBe(200);

    const row = sqlite.prepare(`SELECT event_data FROM audit_logs WHERE id = 'audit-1'`).get() as any;
    expect(row.event_data).not.toContain("o'brien@example.com");
    expect(row.event_data).toContain('the address');

    // Nothing was left behind, so the record of the deletion says nothing of a failure.
    const deleted = sqlite
      .prepare(`SELECT event_data FROM audit_logs WHERE event_type = 'user_deleted'`)
      .get() as any;
    expect(JSON.parse(deleted.event_data).scrub).toBeUndefined();
  });

  it('takes an address with an apostrophe out of the rows nobody wrote under the account', async () => {
    insertUser({ email: "o'brien@example.com" });
    // The service wrote the address down without saying whose it was.
    sqlite.prepare(
      `INSERT INTO audit_logs (id, project_id, event_type, event_status, user_id, event_data, created_at)
       VALUES ('audit-unattributed', ?, 'password_reset_requested', 'failure', NULL, ?, '2026-01-01 00:00:00')`
    ).run(PROJECT, JSON.stringify({ email: "o'brien@example.com", error: 'the mail layer refused' }));

    const response = await request('DELETE', `/api/auth/${PROJECT}/service/users/user-1`);

    expect(response.status).toBe(200);

    const row = sqlite
      .prepare(`SELECT event_data FROM audit_logs WHERE id = 'audit-unattributed'`)
      .get() as any;
    expect(row.event_data).not.toContain("o'brien@example.com");
    expect(row.event_data).toContain('the address');
  });

  it('takes an address with an apostrophe out of free text', async () => {
    insertUser({ email: "o'brien@example.com" });
    sqlite.prepare(
      `INSERT INTO audit_logs (id, project_id, event_type, event_status, user_id, event_data, created_at)
       VALUES ('audit-sentence', ?, 'user_login', 'success', 'user-1', ?, '2026-01-01 00:00:00')`
    ).run(PROJECT, JSON.stringify({ error: "the mail layer refused o'brien@example.com for you" }));

    const response = await request('DELETE', `/api/auth/${PROJECT}/service/users/user-1`);

    expect(response.status).toBe(200);

    const row = sqlite
      .prepare(`SELECT event_data FROM audit_logs WHERE id = 'audit-sentence'`)
      .get() as any;
    expect(row.event_data).toBe('{"error":"the mail layer refused the address for you"}');
  });

  it('takes the address out of a sentence that ends with a mark', async () => {
    insertUser();
    sqlite.prepare(
      `INSERT INTO audit_logs (id, project_id, event_type, event_status, user_id, event_data, created_at)
       VALUES ('audit-mark', ?, 'user_login', 'success', 'user-1', ?, '2026-01-01 00:00:00')`
    ).run(PROJECT, JSON.stringify({ error: 'the mail layer refused member@example.com! for you' }));
    sqlite.prepare(
      `INSERT INTO audit_logs (id, project_id, event_type, event_status, user_id, event_data, created_at)
       VALUES ('audit-question', ?, 'user_login', 'success', 'user-1', ?, '2026-01-01 00:00:00')`
    ).run(PROJECT, JSON.stringify({ error: 'did the mail of member@example.com? go out' }));

    const response = await request('DELETE', `/api/auth/${PROJECT}/service/users/user-1`);

    expect(response.status).toBe(200);

    // The mark is the mark of the sentence: it is not part of the address, and it stays.
    const mark = sqlite
      .prepare(`SELECT event_data FROM audit_logs WHERE id = 'audit-mark'`)
      .get() as any;
    expect(mark.event_data).toBe('{"error":"the mail layer refused the address! for you"}');
    const question = sqlite
      .prepare(`SELECT event_data FROM audit_logs WHERE id = 'audit-question'`)
      .get() as any;
    expect(question.event_data).toBe('{"error":"did the mail of the address? go out"}');
  });

  it('takes the address with a sign in it out and leaves the address the sign may stand for alone', async () => {
    insertUser({ email: 'a_b@example.com' });
    sqlite.prepare(
      `INSERT INTO audit_logs (id, project_id, event_type, event_status, user_id, event_data, created_at)
       VALUES ('audit-1', ?, 'user_login', 'success', 'user-1', ?, '2026-01-01 00:00:00')`
    ).run(PROJECT, JSON.stringify({ email: 'a_b@example.com', method: 'password' }));
    // Another address, whose name holds the sign where the name of the account holds it. A sign is
    // a letter of a name and not a wildcard: the row is about another address.
    sqlite.prepare(
      `INSERT INTO audit_logs (id, project_id, event_type, event_status, user_id, event_data, created_at)
       VALUES ('audit-other', ?, 'password_reset_requested', 'failure', NULL, ?, '2026-01-01 00:00:00')`
    ).run(PROJECT, JSON.stringify({ email: 'axb@example.com' }));

    const response = await request('DELETE', `/api/auth/${PROJECT}/service/users/user-1`);

    expect(response.status).toBe(200);

    const row = sqlite.prepare(`SELECT event_data FROM audit_logs WHERE id = 'audit-1'`).get() as any;
    expect(row.event_data).not.toContain('a_b@example.com');
    const other = sqlite
      .prepare(`SELECT event_data FROM audit_logs WHERE id = 'audit-other'`)
      .get() as any;
    expect(other.event_data).toBe('{"email":"axb@example.com"}');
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

  it('says the scrub did not complete when the address of the account is still inside a row of the account', async () => {
    insertUser();
    // The address of the account is inside a longer address, in the free text of a row of the
    // account. The matcher takes whole addresses out, and a longer token is another address: the
    // address of the account stays in the row.
    sqlite.prepare(
      `INSERT INTO audit_logs (id, project_id, event_type, event_status, user_id, event_data, created_at)
       VALUES ('audit-1', ?, 'user_login', 'success', 'user-1', ?, '2026-01-01 00:00:00')`
    ).run(PROJECT, JSON.stringify({ error: 'the mail layer refused member@example.com2 for you' }));

    const response = await request('DELETE', `/api/auth/${PROJECT}/service/users/user-1`);

    // The account is gone, and the answer says so.
    expect(response.status).toBe(200);
    const row = userRow();
    expect(row.status).toBe('deleted');
    expect(row.email).not.toContain('member@example.com');

    // The record says the scrub did not complete: the address of the account is still in the row,
    // and a scrub that did not find the address is not a scrub that was done.
    const deleted = sqlite
      .prepare(`SELECT event_status, event_data FROM audit_logs WHERE event_type = 'user_deleted'`)
      .get() as any;
    expect(deleted.event_status).toBe('warning');
    expect(JSON.parse(deleted.event_data).scrub).toBe('incomplete');
  });

  it('says the scrub did not complete when the address of the account is only inside another address', async () => {
    insertUser();
    // The service wrote an address down that only holds the address of the account inside it.
    sqlite.prepare(
      `INSERT INTO audit_logs (id, project_id, event_type, event_status, user_id, event_data, created_at)
       VALUES ('audit-unattributed', ?, 'password_reset_requested', 'failure', NULL, ?, '2026-01-01 00:00:00')`
    ).run(PROJECT, JSON.stringify({ email: 'xmember@example.com', error: 'the mail layer refused' }));

    const response = await request('DELETE', `/api/auth/${PROJECT}/service/users/user-1`);

    expect(response.status).toBe(200);

    // The row of the other address is not mangled: it is another address.
    const row = sqlite
      .prepare(`SELECT event_data FROM audit_logs WHERE id = 'audit-unattributed'`)
      .get() as any;
    expect(row.event_data).toBe('{"email":"xmember@example.com","error":"the mail layer refused"}');

    // The record says the scrub did not complete. This warning is a false one: the address of the
    // account is only inside another address, and nothing of the account is really left. A
    // warning that was not needed is the safe direction; a success that is not true is not.
    const deleted = sqlite
      .prepare(`SELECT event_status, event_data FROM audit_logs WHERE event_type = 'user_deleted'`)
      .get() as any;
    expect(deleted.event_status).toBe('warning');
    expect(JSON.parse(deleted.event_data).scrub).toBe('incomplete');
  });

  it('says the scrub did not complete when the address of the account is one the rule of the service does not accept', async () => {
    // The route of the console that makes an account writes an address without asking the rule of
    // the service, so an account may hold an address the matcher does not know: the matcher asks
    // the rule of the service what an address is, and the rule does not accept this one.
    insertUser({ email: 'a@b_c.com' });
    sqlite.prepare(
      `INSERT INTO audit_logs (id, project_id, event_type, event_status, user_id, event_data, created_at)
       VALUES ('audit-1', ?, 'user_login', 'success', 'user-1', ?, '2026-01-01 00:00:00')`
    ).run(PROJECT, JSON.stringify({ error: 'the mail layer refused a@b_c.com for you' }));

    const response = await request('DELETE', `/api/auth/${PROJECT}/service/users/user-1`);

    expect(response.status).toBe(200);

    const deleted = sqlite
      .prepare(`SELECT event_status, event_data FROM audit_logs WHERE event_type = 'user_deleted'`)
      .get() as any;
    expect(deleted.event_status).toBe('warning');
    expect(JSON.parse(deleted.event_data).scrub).toBe('incomplete');
  });

  it('takes the whole address out of a row of the account and records the scrub as done', async () => {
    insertUser();
    // The row of the account holds a longer address in the field of the address. An address is
    // taken out whole, so the longer token goes with it, and nothing of the account is left in the
    // row: the record of the deletion says the scrub was done.
    sqlite.prepare(
      `INSERT INTO audit_logs (id, project_id, event_type, event_status, user_id, event_data, created_at)
       VALUES ('audit-1', ?, 'user_login', 'success', 'user-1', ?, '2026-01-01 00:00:00')`
    ).run(PROJECT, JSON.stringify({ email: 'member@example.com2', method: 'password' }));

    const response = await request('DELETE', `/api/auth/${PROJECT}/service/users/user-1`);

    expect(response.status).toBe(200);

    const row = sqlite.prepare(`SELECT event_data FROM audit_logs WHERE id = 'audit-1'`).get() as any;
    expect(row.event_data).not.toContain('member@example.com');

    const deleted = sqlite
      .prepare(`SELECT event_status, event_data FROM audit_logs WHERE event_type = 'user_deleted'`)
      .get() as any;
    expect(deleted.event_status).toBe('success');
    expect(JSON.parse(deleted.event_data).scrub).toBeUndefined();
  });

  it('records the deletion as done when nothing of the address is left', async () => {
    insertUser();
    sqlite.prepare(
      `INSERT INTO audit_logs (id, project_id, event_type, event_status, user_id, event_data, created_at)
       VALUES ('audit-1', ?, 'user_login', 'success', 'user-1', ?, '2026-01-01 00:00:00')`
    ).run(PROJECT, JSON.stringify({ email: 'member@example.com', method: 'password' }));

    const response = await request('DELETE', `/api/auth/${PROJECT}/service/users/user-1`);

    expect(response.status).toBe(200);

    // The address of the account is gone from the row.
    const row = sqlite.prepare(`SELECT event_data FROM audit_logs WHERE id = 'audit-1'`).get() as any;
    expect(row.event_data).not.toContain('member@example.com');

    // Nothing of the account is left, so the record says the scrub was done.
    const deleted = sqlite
      .prepare(`SELECT event_status, event_data FROM audit_logs WHERE event_type = 'user_deleted'`)
      .get() as any;
    expect(deleted.event_status).toBe('success');
    expect(JSON.parse(deleted.event_data).scrub).toBeUndefined();
  });

  it('ends every session even when the row of the sign-out cannot be written', async () => {
    insertUser();
    await insertSession('session-1', 'the-session-token');
    const original = auditService.logEvent.bind(auditService);
    vi.spyOn(auditService, 'logEvent').mockImplementation(async (env: any, data: any) => {
      if (data.eventType === 'user_logout') throw new Error('the audit table is down');
      return original(env, data);
    });
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});

    const response = await request('POST', `/api/auth/${PROJECT}/service/users/user-1/sessions/end-all`, {});

    // The sessions are ended, and the answer says so: a row that cannot be written does not turn a
    // sign-out that happened into an error.
    expect(response.status).toBe(200);
    const row = sqlite.prepare(`SELECT revoked FROM refresh_tokens WHERE id = 'session-1'`).get() as any;
    expect(row.revoked).toBe(1);
    expect(logged).toHaveBeenCalled();
  });
});
