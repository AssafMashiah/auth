import { CliError, notSignedIn } from './errors.ts';
import type { Io } from './io.ts';
import { rpc } from './mcp.ts';

/** A write that --dry-run held back. */
export class DryRun extends Error {
  readonly request: { method: string; path: string; body?: unknown };

  constructor(request: { method: string; path: string; body?: unknown }) {
    super('Dry run');
    this.request = request;
  }
}

export interface Answer<T> {
  data: T;
  total?: number;
  message?: string;
}

const SECRET = /password|secret|token|key$/i;

/** The same value with every secret in it replaced. */
export function masked(value: unknown, name = ''): unknown {
  if (Array.isArray(value)) return value.map((item) => masked(item));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, masked(item, key)]));
  }
  return typeof value === 'string' && SECRET.test(name) ? '********' : value;
}

/** Call the service and give its answer, or an error in its own words. */
export async function call<T>(
  io: Io,
  url: string,
  method: string,
  path: string,
  options: { token?: string; body?: unknown } = {},
): Promise<Answer<T>> {
  let response: Response;
  try {
    response = await io.fetch(url + path, {
      method,
      redirect: 'error',
      headers: {
        Accept: 'application/json',
        'User-Agent': 'authctl',
        ...(options.token && { Authorization: `Bearer ${options.token}` }),
        ...(options.body !== undefined && { 'Content-Type': 'application/json' }),
      },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      // Long enough for an import of many users.
      signal: AbortSignal.timeout(10 * 60_000),
    });
  } catch (error) {
    const reason = error instanceof Error && error.cause instanceof Error ? ` (${error.cause.message})` : '';
    throw new CliError(`Could not reach ${url}${reason}`);
  }

  const answer = (await response.json().catch(() => null)) as (Answer<T> & { success?: boolean; error?: string }) | null;
  if (!answer || typeof answer !== 'object') {
    throw new CliError(`${url} answered ${response.status} without JSON. Is this the address of the service?`, response.status);
  }
  if (!response.ok || answer.success === false) {
    throw new CliError(answer.error ?? `The service answered ${response.status}`, response.status);
  }
  return answer;
}

/** The admin API, as the admin of one token. */
export class Api {
  readonly url: string;
  private readonly io: Io;
  private readonly token: string;
  private readonly dryRun: boolean;
  private readonly env?: string;

  constructor(io: Io, target: { url: string; token: string; name?: string }, dryRun: boolean) {
    this.io = io;
    this.url = target.url;
    this.token = target.token;
    this.env = target.name;
    this.dryRun = dryRun;
  }

  get<T = any>(path: string, query: Record<string, string | number | undefined> = {}): Promise<Answer<T>> {
    const given = Object.entries(query).filter(([, value]) => value !== undefined);
    const search = new URLSearchParams(given.map(([key, value]): [string, string] => [key, String(value)])).toString();
    return this.request('GET', search ? `${path}?${search}` : path);
  }

  /** Change something. With --dry-run this stops the command and shows the request. */
  send<T = any>(method: 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, body?: unknown): Promise<Answer<T>> {
    if (this.dryRun) throw new DryRun({ method, path: `/api/admin${path}`, body: masked(body) });
    return this.request(method, path, body);
  }

  /** A POST that only reads, so it also runs with --dry-run. */
  ask<T = any>(path: string, body: unknown): Promise<Answer<T>> {
    return this.request('POST', path, body);
  }

  /** The MCP server of the service, which knows every tool it has. */
  rpc<T>(method: string, params: object): Promise<T> {
    return rpc<T>(this.io, { url: this.url, token: this.token }, method, params);
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<Answer<T>> {
    try {
      return await call<T>(this.io, this.url, method, `/api/admin${path}`, { token: this.token, body });
    } catch (error) {
      if (error instanceof CliError && error.status === 401) throw notSignedIn('The token is no longer good.', this.env);
      throw error;
    }
  }
}

/** A part of a path that came from the command line. */
export const seg = (value: string) => encodeURIComponent(value);
