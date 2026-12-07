import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { accountEventEmailService } from '../../src/services/account-event-email-service';
import { emailService } from '../../src/services/email-service';
import { projectService } from '../../src/services/project-service';
import { auditService } from '../../src/services/audit-service';
import type { Env } from '../../src/types';

/**
 * The account event notices, against a real SQLite database built from the migrations.
 * The mail is the only thing mocked; the account and the audit log are the real ones.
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
const PROJECT_ID = 'calisthenics_care';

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

describe('AccountEventEmailService', () => {
  let sqlite: DatabaseSync;
  let env: Env;

  const insertUser = (overrides: Record<string, any> = {}) => {
    sqlite.prepare(
      `INSERT INTO ${USER_TABLE}
       (id, email, email_verified, display_name, status)
       VALUES ('user-1', 'member@example.com', 1, 'Member', 'active')`
    ).run();
    for (const [column, value] of Object.entries(overrides)) {
      sqlite.prepare(`UPDATE ${USER_TABLE} SET ${column} = ? WHERE id = 'user-1'`).run(value);
    }
  };

  const auditRows = () =>
    sqlite
      .prepare(`SELECT event_type, event_status, user_id, event_data
                 FROM audit_logs WHERE event_type = 'account_event_email' ORDER BY created_at, rowid`)
      .all() as any[];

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
    env = { DB: d1(sqlite) } as unknown as Env;
    vi.spyOn(emailService, 'sendProjectTemplate').mockResolvedValue(undefined);
  });

  afterEach(() => { vi.restoreAllMocks(); sqlite.close(); });

  it('sends the notice to the address and writes the attempt down', async () => {
    insertUser();

    const result = await accountEventEmailService.sendAccountEventEmail(env, {
      projectId: PROJECT_ID,
      userId: 'user-1',
      to: 'member@example.com',
      template: 'password_changed',
    });

    expect(result).toEqual({ sent: true, attempts: 1 });
    expect(emailService.sendProjectTemplate).toHaveBeenCalledWith(
      env, 'member@example.com', PROJECT_ID, 'password_changed', {},
    );

    const rows = auditRows();
    expect(rows).toHaveLength(1);
    expect(rows[0].event_status).toBe('success');
    expect(rows[0].user_id).toBe('user-1');
    expect(JSON.parse(rows[0].event_data)).toEqual({ template: 'password_changed', attempt: 1 });
  });

  it('refuses a template that is not one of the four', async () => {
    insertUser();

    const result = await accountEventEmailService.sendAccountEventEmail(env, {
      projectId: PROJECT_ID,
      userId: 'user-1',
      to: 'member@example.com',
      template: 'welcome' as any,
    });

    expect(result.sent).toBe(false);
    expect(result.attempts).toBe(0);
    expect(result.error).toContain('template');
    expect(emailService.sendProjectTemplate).not.toHaveBeenCalled();

    // The refusal is written down: a member who was not told leaves a trace.
    const rows = auditRows();
    expect(rows).toHaveLength(1);
    expect(rows[0].event_status).toBe('warning');
    expect(rows[0].user_id).toBe('user-1');
    expect(JSON.parse(rows[0].event_data)).toEqual({
      template: 'welcome', reason: expect.stringContaining('template'),
    });
  });

  it('refuses an address that is empty', async () => {
    insertUser();

    const result = await accountEventEmailService.sendAccountEventEmail(env, {
      projectId: PROJECT_ID,
      userId: 'user-1',
      to: '   ',
      template: 'sessions_ended',
    });

    expect(result.sent).toBe(false);
    expect(result.attempts).toBe(0);
    expect(result.error).toContain('address');
    expect(emailService.sendProjectTemplate).not.toHaveBeenCalled();

    const rows = auditRows();
    expect(rows).toHaveLength(1);
    expect(rows[0].event_status).toBe('warning');
    expect(JSON.parse(rows[0].event_data)).toEqual({
      template: 'sessions_ended', reason: expect.stringContaining('address'),
    });
  });

  it('refuses data that carries a password, a token or a member history', async () => {
    insertUser();

    for (const key of ['password', 'reset_token', 'member_history']) {
      const result = await accountEventEmailService.sendAccountEventEmail(env, {
        projectId: PROJECT_ID,
        userId: 'user-1',
        to: 'member@example.com',
        template: 'account_deleted',
        data: { [key]: 'a value' },
      });

      expect(result.sent, key).toBe(false);
      expect(result.attempts, key).toBe(0);
      expect(result.error, key).toContain(key);
    }

    expect(emailService.sendProjectTemplate).not.toHaveBeenCalled();

    // One row for each refusal.
    const rows = auditRows();
    expect(rows).toHaveLength(3);
    expect(rows.every(row => row.event_status === 'warning')).toBe(true);
    expect(rows.map(row => JSON.parse(row.event_data).template)).toEqual([
      'account_deleted', 'account_deleted', 'account_deleted',
    ]);
    expect(rows.map(row => JSON.parse(row.event_data).reason)).toEqual([
      expect.stringContaining('password'),
      expect.stringContaining('reset_token'),
      expect.stringContaining('member_history'),
    ]);
  });

  it('refuses an account that is gone', async () => {
    insertUser({ status: 'deleted' });

    const result = await accountEventEmailService.sendAccountEventEmail(env, {
      projectId: PROJECT_ID,
      userId: 'user-1',
      to: 'member@example.com',
      template: 'address_changed',
    });

    expect(result.sent).toBe(false);
    expect(result.attempts).toBe(0);
    expect(result.error).toContain('account');
    expect(emailService.sendProjectTemplate).not.toHaveBeenCalled();

    const rows = auditRows();
    expect(rows).toHaveLength(1);
    expect(rows[0].event_status).toBe('warning');
    expect(JSON.parse(rows[0].event_data)).toEqual({
      template: 'address_changed', reason: expect.stringContaining('account'),
    });
  });

  it('refuses an account whose address is not confirmed', async () => {
    insertUser({ email_verified: 0 });

    const result = await accountEventEmailService.sendAccountEventEmail(env, {
      projectId: PROJECT_ID,
      userId: 'user-1',
      to: 'member@example.com',
      template: 'address_changed',
    });

    expect(result.sent).toBe(false);
    expect(result.attempts).toBe(0);
    expect(result.error).toContain('confirmed');
    expect(emailService.sendProjectTemplate).not.toHaveBeenCalled();

    const rows = auditRows();
    expect(rows).toHaveLength(1);
    expect(rows[0].event_status).toBe('warning');
    expect(JSON.parse(rows[0].event_data)).toEqual({
      template: 'address_changed', reason: expect.stringContaining('confirmed'),
    });
  });

  it('writes down a guard that breaks, so the notice is not lost', async () => {
    insertUser();
    vi.spyOn(projectService, 'getProject').mockRejectedValue(new Error('the database is down'));

    const result = await accountEventEmailService.sendAccountEventEmail(env, {
      projectId: PROJECT_ID,
      userId: 'user-1',
      to: 'member@example.com',
      template: 'sessions_ended',
    });

    // The guard itself broke: nothing was sent, and the record says so.
    expect(result.sent).toBe(false);
    expect(result.attempts).toBe(0);
    expect(result.error).toContain('the database is down');
    expect(emailService.sendProjectTemplate).not.toHaveBeenCalled();

    const rows = auditRows();
    expect(rows).toHaveLength(1);
    expect(rows[0].event_status).toBe('failure');
    expect(JSON.parse(rows[0].event_data)).toEqual({
      template: 'sessions_ended', reason: expect.stringContaining('the database is down'),
    });
  });

  it('tries three times when the mail fails, writes every attempt down and does not throw', async () => {
    insertUser();
    vi.spyOn(emailService, 'sendProjectTemplate').mockRejectedValue(new Error('the provider is down'));

    const result = await accountEventEmailService.sendAccountEventEmail(env, {
      projectId: PROJECT_ID,
      userId: 'user-1',
      to: 'member@example.com',
      template: 'sessions_ended',
    });

    expect(result.sent).toBe(false);
    expect(result.attempts).toBe(3);
    expect(result.error).toContain('the provider is down');
    expect(emailService.sendProjectTemplate).toHaveBeenCalledTimes(3);

    const rows = auditRows();
    expect(rows).toHaveLength(3);
    expect(rows.map(row => row.event_status)).toEqual(['failure', 'failure', 'failure']);
    expect(rows.map(row => JSON.parse(row.event_data).attempt)).toEqual([1, 2, 3]);
    expect(JSON.parse(rows[0].event_data)).toEqual({
      template: 'sessions_ended', attempt: 1, error: 'the provider is down',
    });
  });

  it('stops at the first success', async () => {
    insertUser();
    const send = vi.spyOn(emailService, 'sendProjectTemplate')
      .mockRejectedValueOnce(new Error('the provider is down'))
      .mockResolvedValue(undefined);

    const result = await accountEventEmailService.sendAccountEventEmail(env, {
      projectId: PROJECT_ID,
      userId: 'user-1',
      to: 'member@example.com',
      template: 'sessions_ended',
    });

    expect(result).toEqual({ sent: true, attempts: 2 });
    expect(send).toHaveBeenCalledTimes(2);

    const rows = auditRows();
    expect(rows.map(row => row.event_status)).toEqual(['failure', 'success']);
    expect(JSON.parse(rows[1].event_data)).toEqual({ template: 'sessions_ended', attempt: 2 });
  });

  it('never throws into the account flow, whatever it is given', async () => {
    insertUser();

    for (const input of [undefined, null, {}, { projectId: PROJECT_ID }] as any[]) {
      const result = await accountEventEmailService.sendAccountEventEmail(env, input);
      expect(result.sent, JSON.stringify(input)).toBe(false);
      expect(result.error, JSON.stringify(input)).toBeTruthy();
    }

    expect(emailService.sendProjectTemplate).not.toHaveBeenCalled();
  });

  it('never throws into the account flow when the failure has no words of its own', async () => {
    insertUser();

    // A failure is not always an Error: it may be a value with no primitive conversion of its own,
    // or a Symbol. Asking such a value for its words throws, and a failure that throws while it is
    // written down takes the tries that were never made with it.
    for (const failure of [Object.create(null), Symbol('the mail layer refused')]) {
      vi.spyOn(emailService, 'sendProjectTemplate').mockRejectedValue(failure);

      const result = await accountEventEmailService.sendAccountEventEmail(env, {
        projectId: PROJECT_ID,
        userId: 'user-1',
        to: 'member@example.com',
        template: 'sessions_ended',
      });

      expect(result.sent).toBe(false);
      expect(result.attempts).toBe(3);
      expect(typeof result.error).toBe('string');
    }

    // Every try is written down: the failure of the mail is not lost.
    const rows = auditRows();
    expect(rows).toHaveLength(6);
    expect(rows.every(row => row.event_status === 'failure')).toBe(true);
  });

  it('writes the failure of a malformed call without a project', async () => {
    const log = vi.spyOn(auditService, 'logEvent');

    const result = await accountEventEmailService.sendAccountEventEmail(env, undefined as any);

    expect(result.sent).toBe(false);
    // The project of the call is not known, so the row carries none: the column is nullable and the
    // row is really written.
    expect(log).toHaveBeenCalledWith(env, expect.objectContaining({
      projectId: undefined,
      userId: undefined,
    }));
  });

  it('never leaves the address in the record', async () => {
    insertUser();
    vi.spyOn(emailService, 'sendProjectTemplate')
      .mockRejectedValue(new Error('member@example.com was refused'));

    await accountEventEmailService.sendAccountEventEmail(env, {
      projectId: PROJECT_ID,
      userId: 'user-1',
      to: 'member@example.com',
      template: 'account_deleted',
    });

    const rows = auditRows();
    expect(rows).toHaveLength(3);
    for (const row of rows) {
      expect(row.event_data).not.toContain('member@example.com');
    }
  });
});
