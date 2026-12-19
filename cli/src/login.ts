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

/** What kind of token to ask for. The admin sees it and decides. */
export interface TokenWish {
  name?: string;
  readOnly?: boolean;
  project?: string;
  days?: number;
  noBrowser?: boolean;
}

const fromFlags = (context: Context): TokenWish => ({
  name: context.text('name'),
  readOnly: context.on('read-only'),
  project: context.text('project'),
  days: context.number('days'),
  noBrowser: context.on('no-browser'),
});

const WAIT_MS = 5 * 60_000;
const random = () => randomBytes(32).toString('base64url');

/**
 * Get a token by asking an admin in the browser.
 *
 * The browser gives back a one-time code, and the code only works together with the verifier, which never
 * leaves this process. The CLI sees no password and no session.
 */
export async function requestToken(context: Context, url: string, wish: TokenWish = fromFlags(context)): Promise<NewToken> {
  if (context.dryRun) throw new UsageError('A sign-in has no dry run');
  const { io } = context;
  const days = wish.days ?? 90;
  if (days < 1 || days > 365) throw new UsageError('--days is 1 to 365');

  const verifier = random();
  const state = random();
  const page = new URL('/admin/cli', url);
  page.search = new URLSearchParams({
    name: wish.name ?? `authctl on ${hostname()}`,
    scope: wish.readOnly ? 'read' : 'write',
    days: String(days),
    challenge: createHash('sha256').update(verifier).digest('base64url'),
    state,
    ...(wish.project && { project: wish.project }),
  }).toString();

  const code = wish.noBrowser ? await codeByHand(io, page) : await codeFromBrowser(io, page, state);
  const { data } = await call<NewToken>(io, url, 'POST', '/api/admin/cli/token', { body: { code, verifier } });
  return data;
}

async function codeByHand(io: Io, page: URL): Promise<string> {
  if (!io.interactive) throw new UsageError('--no-browser needs somebody to enter the code. Set AUTHCTL_TOKEN instead.');
  io.err(`Open this address, approve, and copy the code:\n\n  ${page}\n\n`);
  return (await io.ask('Code: ')).trim();
}

interface Wait {
  /** A fixed port, for a provider that has to know the address. Any free one otherwise. */
  port?: number;
  /** What to open, once the port is known. */
  address(port: number): string;
  /** What the browser brought: a value, an error, or nothing when the call is not for us. */
  accept(query: URLSearchParams): { value: string } | { error: string } | undefined;
  ask: string;
}

/** Wait on this machine for the browser to bring an answer. Nothing outside it can reach the address. */
export async function waitForBrowser(io: Io, { port = 0, address, accept, ask }: Wait): Promise<string> {
  let timer: NodeJS.Timeout | undefined;
  const server = createServer();
  try {
    return await new Promise<string>((resolve, reject) => {
      server.on('request', (request, response) => {
        const answer = accept(new URL(request.url ?? '/', 'http://127.0.0.1').searchParams);
        response.writeHead(answer ? 200 : 400, { 'Content-Type': 'text/plain; charset=utf-8', Connection: 'close' });
        response.end(!answer ? 'This is not the sign-in that authctl waits for.'
          : 'error' in answer ? `${answer.error}. You can close this tab.`
            : 'Done. Go back to the terminal. You can close this tab.');
        if (answer) response.on('close', () => ('error' in answer ? reject(new CliError(answer.error)) : resolve(answer.value)));
      });
      server.on('error', (error: NodeJS.ErrnoException) => reject(
        error.code === 'EADDRINUSE' ? new CliError(`Port ${port} is taken. Choose another one with --port`) : error,
      ));
      server.listen(port, '127.0.0.1', () => {
        const url = address((server.address() as AddressInfo).port);
        io.err(`${ask} If it did not open, go to:\n\n  ${url}\n\n`);
        io.open(url);
      });
      timer = setTimeout(() => reject(new CliError('Nobody finished the sign-in in five minutes')), WAIT_MS);
    });
  } finally {
    clearTimeout(timer);
    server.close();
  }
}

const codeFromBrowser = (io: Io, page: URL, state: string) => waitForBrowser(io, {
  ask: 'Approve the sign-in in your browser.',
  address: (port) => {
    page.searchParams.set('port', String(port));
    return page.toString();
  },
  accept: (query) => {
    // Another page may call this address too. Only the one that was opened knows the state.
    if (query.get('state') !== state) return undefined;
    if (query.get('error') === 'denied') return { error: 'The sign-in was cancelled in the browser' };
    const code = query.get('code');
    return code ? { value: code } : undefined;
  },
});

/** End a token with itself. A token that is already over counts as ended. */
export async function endToken(io: Io, target: { url: string; token: string }): Promise<boolean> {
  try {
    await call(io, target.url, 'DELETE', '/api/admin/tokens/current', { token: target.token });
    return true;
  } catch (error) {
    return error instanceof CliError && error.status === 401;
  }
}
