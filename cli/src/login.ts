import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { hostname } from 'node:os';
import { call } from './api.ts';
import type { Context, FlagSpec } from './command.ts';
import { CliError, UsageError } from './errors.ts';
import type { Io } from './io.ts';

export interface NewToken {
  id: string;
  name: string;
  scope: 'read' | 'write';
  projectId: string | null;
  expiresAt: string;
  token: string;
}

export const TOKEN_FLAGS: Record<string, FlagSpec> = {
  name: { value: 'NAME', help: 'What the token is called in the list' },
  'read-only': { help: 'A token that changes nothing' },
  project: { value: 'ID', help: 'A token for this project only' },
  days: { value: 'DAYS', help: 'How long it lasts, 1 to 365. The default is 90' },
  'no-browser': { help: 'Show the address to open on another device, and ask for the code' },
};

const WAIT_MS = 5 * 60_000;
const random = () => randomBytes(32).toString('base64url');

/**
 * Get a token by asking an admin in the browser.
 *
 * The browser gives back a one-time code, and the code only works together with the verifier, which never
 * leaves this process. The CLI sees no password and no session.
 */
export async function requestToken(context: Context, url: string): Promise<NewToken> {
  if (context.dryRun) throw new UsageError('A sign-in has no dry run');
  const { io } = context;
  const days = context.number('days') ?? 90;
  if (days < 1 || days > 365) throw new UsageError('--days is 1 to 365');

  const verifier = random();
  const state = random();
  const page = new URL('/admin/cli', url);
  page.search = new URLSearchParams({
    name: context.text('name') ?? `authctl on ${hostname()}`,
    scope: context.on('read-only') ? 'read' : 'write',
    days: String(days),
    challenge: createHash('sha256').update(verifier).digest('base64url'),
    state,
    ...(context.text('project') && { project: context.text('project')! }),
  }).toString();

  const code = context.on('no-browser') ? await codeByHand(io, page) : await codeFromBrowser(io, page, state);
  const { data } = await call<NewToken>(io, url, 'POST', '/api/admin/cli/token', { body: { code, verifier } });
  return data;
}

async function codeByHand(io: Io, page: URL): Promise<string> {
  if (!io.interactive) throw new UsageError('--no-browser needs somebody to enter the code. Set AUTHCTL_TOKEN instead.');
  io.err(`Open this address, approve, and copy the code:\n\n  ${page}\n\n`);
  return (await io.ask('Code: ')).trim();
}

/** Wait on this machine for the browser to bring the code. Nothing outside it can reach the address. */
async function codeFromBrowser(io: Io, page: URL, state: string): Promise<string> {
  let timer: NodeJS.Timeout | undefined;
  const server = createServer();
  try {
    return await new Promise<string>((resolve, reject) => {
      server.on('request', (request, response) => {
        const answer = new URL(request.url ?? '/', 'http://127.0.0.1').searchParams;
        const code = answer.get('code');
        const denied = answer.get('error') === 'denied';
        // Another page may call this address too. Only the one that was opened knows the state.
        const mine = answer.get('state') === state && Boolean(code || denied);
        response.writeHead(mine ? 200 : 400, { 'Content-Type': 'text/plain; charset=utf-8', Connection: 'close' });
        response.end(!mine ? 'This is not the sign-in that authctl waits for.'
          : denied ? 'Cancelled. You can close this tab.'
            : 'Approved. Go back to the terminal. You can close this tab.');
        if (mine) response.on('close', () => (denied ? reject(new CliError('The sign-in was cancelled in the browser')) : resolve(code!)));
      });
      server.on('error', reject);
      server.listen(0, '127.0.0.1', () => {
        page.searchParams.set('port', String((server.address() as AddressInfo).port));
        io.err(`Approve the sign-in in your browser. If it did not open, go to:\n\n  ${page}\n\n`);
        io.open(page.toString());
      });
      timer = setTimeout(() => reject(new CliError('Nobody approved the sign-in in five minutes')), WAIT_MS);
    });
  } finally {
    clearTimeout(timer);
    server.close();
  }
}

/** End a token with itself. A token that is already over counts as ended. */
export async function endToken(io: Io, target: { url: string; token: string }): Promise<boolean> {
  try {
    await call(io, target.url, 'DELETE', '/api/admin/tokens/current', { token: target.token });
    return true;
  } catch (error) {
    return error instanceof CliError && error.status === 401;
  }
}
