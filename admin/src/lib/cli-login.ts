/** What `authctl login` asks for, as it stands in the address of the approval page. */
export interface CliRequest {
  name: string;
  scope: 'read' | 'write';
  expiresInDays: number;
  projectId?: string;
  challenge: string;
  state: string;
  /** Where the CLI listens on this computer. Without it, the admin copies the code by hand. */
  port?: number;
}

const whole = (text: string | null, min: number, max: number): number | null => {
  const value = text && /^\d{1,5}$/.test(text) ? Number(text) : NaN;
  return value >= min && value <= max ? value : null;
};

/** Read the address. Anybody can write one, so a part that is wrong refuses all of it. */
export function readCliRequest(search: string): CliRequest | null {
  const q = new URLSearchParams(search);
  const name = q.get('name')?.trim();
  const scope = q.get('scope');
  const expiresInDays = whole(q.get('days'), 1, 365);
  const challenge = q.get('challenge') ?? '';
  const state = q.get('state');
  const port = q.has('port') ? whole(q.get('port'), 1024, 65535) : undefined;
  if (!name || (scope !== 'read' && scope !== 'write') || !expiresInDays || !state || port === null) return null;
  if (!/^[A-Za-z0-9_-]{43}$/.test(challenge)) return null;
  return { name, scope, expiresInDays, projectId: q.get('project') || undefined, challenge, state, port };
}

/** The address that tells the CLI, always on this computer. Null when the CLI does not listen. */
export function answerUrl(request: CliRequest, answer: { code: string } | { error: 'denied' }): string | null {
  if (!request.port) return null;
  return `http://127.0.0.1:${request.port}/?${new URLSearchParams({ ...answer, state: request.state })}`;
}

type Kept = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

const KEY = 'cli_login';
const KEPT_MS = 10 * 60_000;

/** Signing in with Google leaves the page. This brings the admin back to the request afterwards. */
export function rememberCliLogin(search: string, kept: Kept = sessionStorage, now = Date.now()): void {
  kept.setItem(KEY, JSON.stringify({ search, until: now + KEPT_MS }));
}

/** The path of the request that still waits, if there is one. */
export function pendingCliLogin(kept: Kept = sessionStorage, now = Date.now()): string | null {
  const { search, until } = JSON.parse(kept.getItem(KEY) ?? '{}') as { search?: string; until?: number };
  return search && until && now < until ? `/cli${search}` : null;
}

export const forgetCliLogin = (kept: Kept = sessionStorage): void => kept.removeItem(KEY);
