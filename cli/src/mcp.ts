import { CliError, SignInError } from './errors.ts';
import type { Io } from './io.ts';

/** A tool of the service, as its MCP server describes it. */
export interface Tool {
  name: string;
  title?: string;
  description?: string;
  inputSchema: { properties?: Record<string, unknown>; required?: string[] };
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean };
}

/** The answer of the server, which comes as JSON or as the one event of a stream. */
function answerIn(text: string): any {
  const lines = text.trimStart().startsWith('{') ? [text]
    : text.split(/\r?\n/).filter((line) => line.startsWith('data:')).map((line) => line.slice(5));
  for (const line of lines) {
    try {
      const message = JSON.parse(line);
      if (message && ('result' in message || 'error' in message)) return message;
    } catch { /* Not the answer. */ }
  }
  return undefined;
}

/** Send one request to the MCP server of the service. */
export async function rpc<T>(io: Io, target: { url: string; token: string }, method: string, params: object): Promise<T> {
  const url = `${target.url}/mcp`;
  let response: Response;
  try {
    response = await io.fetch(url, {
      method: 'POST',
      redirect: 'error',
      headers: {
        Accept: 'application/json, text/event-stream',
        'Content-Type': 'application/json',
        'User-Agent': 'authctl',
        Authorization: `Bearer ${target.token}`,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      signal: AbortSignal.timeout(10 * 60_000),
    });
  } catch {
    throw new CliError(`Could not reach ${url}`);
  }
  if (response.status === 401) throw new SignInError('The token is no longer good. Run: authctl login', 401);
  const message = answerIn(await response.text());
  if (!message) throw new CliError(`${url} answered ${response.status} and no result`, response.status);
  if (message.error) throw new CliError(message.error.message ?? 'The service refused the call');
  return message.result as T;
}
