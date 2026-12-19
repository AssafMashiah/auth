import type { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Env } from '../../src/types';
import { adminApi, insertAdmin } from '../helpers/admin-api';
import { d1, insertProject, migratedDatabase } from '../helpers/sqlite-d1';

/** Following the audit log: each call asks for what is new, and the database does the filtering. */
describe('GET /api/admin/audit-logs', () => {
  let sqlite: DatabaseSync;
  let env: Env;
  let rowsRead: number;
  const api = adminApi(() => env);

  const log = (id: string, createdAt: string, projectId: string | null = null, eventType = 'user_login') =>
    sqlite.prepare('INSERT INTO audit_logs (id, project_id, event_type, created_at) VALUES (?, ?, ?, ?)')
      .run(id, projectId, eventType, createdAt);
  const ids = async (query: string) => {
    const response = await api.asSession('root', 'GET', `/audit-logs${query}`);
    expect(response.status).toBe(200);
    return ((await response.json()) as any).data.map((entry: any) => entry.id);
  };

  beforeEach(async () => {
    sqlite = migratedDatabase();
    const database = d1(sqlite);
    rowsRead = 0;
    env = {
      DB: {
        ...database,
        prepare(sql: string) {
          const statement = database.prepare(sql);
          const raw = statement.raw.bind(statement);
          statement.raw = async () => {
            const rows = await raw();
            if (/from "audit_logs"/.test(sql)) rowsRead += rows.length;
            return rows;
          };
          return statement;
        },
      },
    } as unknown as Env;
    await insertAdmin(sqlite, 'root', 'super_admin');
    insertProject(sqlite, 'app_one', 'app-one');
    log('old', '2026-01-01 10:00:00', 'app_one');
    log('mid-1', '2026-01-01 11:00:00');
    log('mid-2', '2026-01-01 11:00:00', 'app_one', 'user_logout');
    log('new', '2026-01-01 12:00:00', 'app_one');
  });
  afterEach(() => sqlite.close());

  it('gives the newest first, and the later of two from the same second first', async () => {
    expect(await ids('')).toEqual(['new', 'mid-2', 'mid-1', 'old']);
  });

  it('gives what happened since a moment, with the moment itself', async () => {
    expect(await ids('?since=2026-01-01T11:00:00.000Z')).toEqual(['new', 'mid-2', 'mid-1']);
    expect(await ids(`?since=${encodeURIComponent('2026-01-01T13:30:00+02:00')}`)).toEqual(['new']);
  });

  it('combines it with the other filters', async () => {
    expect(await ids('?since=2026-01-01T11:00:00Z&projectId=app_one')).toEqual(['new', 'mid-2']);
    expect(await ids('?since=2026-01-01T11:00:00Z&eventType=user_logout')).toEqual(['mid-2']);
  });

  it('refuses a moment that is none', async () => {
    expect((await api.asSession('root', 'GET', '/audit-logs?since=yesterday')).status).toBe(400);
  });

  it('reads only the rows it answers with', async () => {
    expect(await ids('?limit=2')).toEqual(['new', 'mid-2']);
    expect(rowsRead).toBe(2);
  });

  it('keeps the old answer for a limit that makes no sense', async () => {
    expect(await ids('?limit=nope')).toHaveLength(4);
    expect(await ids('?limit=0')).toHaveLength(4);
  });

  it('has an index for the time, so that following the log does not read all of it', () => {
    const plan = sqlite.prepare("EXPLAIN QUERY PLAN SELECT * FROM audit_logs WHERE created_at >= '2026' ORDER BY created_at DESC, rowid DESC LIMIT 5").all() as any[];
    expect(plan.map((step) => step.detail).join()).toContain('idx_audit_logs_created');
    expect(plan.map((step) => step.detail).join()).not.toContain('TEMP B-TREE');
  });
});
