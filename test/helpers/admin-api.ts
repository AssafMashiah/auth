import type { DatabaseSync } from 'node:sqlite';
import app from '../../src/index';
import type { Env } from '../../src/types';
import { hashToken } from '../../src/utils/crypto';

export type Role = 'super_admin' | 'admin' | 'viewer';

/** Add an admin with a browser session that is still good. The session token is `<id>-session`. */
export async function insertAdmin(sqlite: DatabaseSync, id: string, role: Role) {
  sqlite.prepare(
    `INSERT INTO admin_users (id, email, password_hash, display_name, role, enabled) VALUES (?, ?, 'x', ?, ?, 1)`
  ).run(id, `${id}@example.com`, id, role);
  sqlite.prepare(
    `INSERT INTO admin_sessions (id, admin_user_id, session_token_hash, expires_at) VALUES (?, ?, ?, ?)`
  ).run(`${id}-session-row`, id, await hashToken(`${id}-session`), new Date(Date.now() + 1800_000).toISOString());
}

/** Call the admin API as a browser session, as an API token, or as nobody. */
export function adminApi(env: () => Env) {
  const send = (method: string, path: string, body: unknown, headers: Record<string, string>) =>
    app.fetch(
      new Request(`http://localhost/api/admin${path}`, {
        method,
        headers: { 'Content-Type': 'application/json', ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
      env(),
    );

  return {
    send,
    asSession: (admin: string, method: string, path: string, body?: unknown) =>
      send(method, path, body, {
        Cookie: `admin_session=${admin}-session; admin_csrf=csrf`,
        'X-CSRF-Token': 'csrf',
      }),
    asToken: (token: string, method: string, path: string, body?: unknown) =>
      send(method, path, body, { Authorization: `Bearer ${token}` }),
  };
}
