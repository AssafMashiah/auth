import type { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Env } from '../../src/types';
import { adminApi, insertAdmin } from '../helpers/admin-api';
import { d1, insertProject, migratedDatabase } from '../helpers/sqlite-d1';

/**
 * How the CLI gets its token: an admin approves in the browser, the browser hands a one-time code to the
 * CLI, and the CLI trades the code for a token. The code is worth nothing without the secret the CLI kept.
 */
const VERIFIER = 'a'.repeat(43);
const challengeOf = (verifier: string) => createHash('sha256').update(verifier).digest('base64url');
const REQUEST = { name: 'laptop', scope: 'write', expiresInDays: 30, challenge: challengeOf(VERIFIER) };

describe('Signing the CLI in', () => {
  let sqlite: DatabaseSync;
  let env: Env;
  const api = adminApi(() => env);

  const approve = async (admin = 'root', body: object = REQUEST) => {
    const response = await api.asSession(admin, 'POST', '/cli/approve', body);
    return { response, code: ((await response.json()) as any).data?.code as string };
  };
  const redeem = (code: string, verifier = VERIFIER) => api.send('POST', '/cli/token', { code, verifier }, {});
  const tokens = () => (sqlite.prepare('SELECT COUNT(*) AS n FROM admin_api_tokens').get() as { n: number }).n;

  beforeEach(async () => {
    sqlite = migratedDatabase();
    env = { DB: d1(sqlite) } as unknown as Env;
    await insertAdmin(sqlite, 'root', 'super_admin');
    insertProject(sqlite, 'app_one', 'app-one');
  });

  afterEach(() => sqlite.close());

  it('trades an approved code for a token that works', async () => {
    const { response, code } = await approve();
    expect(response.status).toBe(201);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(tokens()).toBe(0);

    const redeemed = await redeem(code);
    expect(redeemed.status).toBe(201);
    expect(redeemed.headers.get('Cache-Control')).toBe('no-store');
    const token = ((await redeemed.json()) as any).data;
    expect(token).toMatchObject({ name: 'laptop', scope: 'write', projectId: null, adminUserId: 'root' });
    expect((Date.parse(token.expiresAt) - Date.now()) / 86400_000).toBeCloseTo(30, 1);

    const who = await api.asToken(token.token, 'GET', '/whoami');
    expect(((await who.json()) as any).data.admin.id).toBe('root');
  });

  it('keeps only the hash of the code', async () => {
    const { code } = await approve();
    expect(JSON.stringify(sqlite.prepare('SELECT * FROM admin_cli_codes').all())).not.toContain(code);
  });

  it('takes a code once', async () => {
    const { code } = await approve();
    await redeem(code);
    expect((await redeem(code)).status).toBe(401);
    expect(tokens()).toBe(1);
  });

  it('refuses a code without the secret of the CLI that asked, and ends the code', async () => {
    const { code } = await approve();
    expect((await redeem(code, 'b'.repeat(43))).status).toBe(401);
    expect((await redeem(code)).status).toBe(401);
    expect(tokens()).toBe(0);
  });

  it('refuses a code that is too old, and clears it at the next approval', async () => {
    const { code } = await approve();
    sqlite.prepare('UPDATE admin_cli_codes SET expires_at = ?').run(new Date(Date.now() - 1000).toISOString());
    await approve();
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM admin_cli_codes').get()).toEqual({ n: 1 });
    expect((await redeem(code)).status).toBe(401);
  });

  it('refuses a code that was never given out', async () => {
    expect((await redeem('x'.repeat(43))).status).toBe(401);
  });

  it('refuses a code once its admin is disabled', async () => {
    const { code } = await approve();
    sqlite.exec('UPDATE admin_users SET enabled = 0');
    expect((await redeem(code)).status).toBe(401);
    expect(tokens()).toBe(0);
  });

  it('limits the token to the approved project, and knows when there is no such project', async () => {
    const { code } = await approve('root', { ...REQUEST, projectId: 'app_one' });
    expect(((await (await redeem(code)).json()) as any).data.projectId).toBe('app_one');
    expect((await approve('root', { ...REQUEST, projectId: 'nope' })).response.status).toBe(404);
  });

  it('lets every role approve a token for itself', async () => {
    await insertAdmin(sqlite, 'eyes', 'viewer');
    const { code } = await approve('eyes');
    expect(((await (await redeem(code)).json()) as any).data.adminUserId).toBe('eyes');
  });

  it('needs a signed-in browser with its CSRF token, and never an API token', async () => {
    expect((await api.send('POST', '/cli/approve', REQUEST, {})).status).toBe(401);
    expect((await api.send('POST', '/cli/approve', REQUEST, { Cookie: 'admin_session=root-session' })).status).toBe(403);
    const { code } = await approve();
    const { token } = ((await (await redeem(code)).json()) as any).data;
    expect((await api.asToken(token, 'POST', '/cli/approve', REQUEST)).status).toBe(403);
  });

  it('refuses a challenge that is not a SHA-256 hash', async () => {
    expect((await approve('root', { ...REQUEST, challenge: 'short' })).response.status).toBe(400);
  });
});
