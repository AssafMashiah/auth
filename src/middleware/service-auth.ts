import { Context, Next } from 'hono';
import type { Env, Variables } from '../types';
import { sha256Hex } from '../utils/crypto';
import { AuthenticationError, ServiceUnavailableError } from '../utils/errors';

/**
 * Service Authentication Middleware - the token of the service, not a person's session.
 *
 * The service routes act on one account of one project without anybody signing in. The caller holds a
 * bearer token that belongs to the project in the path. The token is never written down and never comes
 * near an answer: it is compared by its SHA-256 digest, in constant time, and a refusal says nothing
 * about which part was wrong.
 *
 * A token of one project never reaches the accounts of another: the token that is looked up is the one
 * of the project in the path, so the token of another project is simply a wrong token here.
 */
export async function serviceAuthMiddleware<Path extends string>(
  c: Context<{ Bindings: Env; Variables: Variables }, Path>,
  next: Next
) {
  const projectId: string | undefined = c.req.param('projectId');
  const token = bearerToken(c.req.header('Authorization'));

  if (!token) {
    throw new AuthenticationError('No service token was given');
  }

  // The secret is read once. A secret that cannot be read at all is an outage of the service
  // for every project; an entry that cannot be read is an outage of its own project only.
  const tokens = readServiceTokens(c.env);
  const entry = projectId === undefined ? undefined : tokenOf(tokens, projectId);

  // A project without a token of its own is compared just the same, so that it cannot be told apart
  // from a wrong token by how long the answer takes. The empty token matches nothing, and the answer
  // says nothing about which projects have a token.
  const expected = typeof entry === 'string' ? entry : '';
  const matches = await digestMatches(token, expected);

  if (entry !== undefined && typeof entry !== 'string') {
    // The entry of this project cannot be read, so this project cannot be served. The other
    // projects keep working.
    throw new ServiceUnavailableError('The service tokens could not be read');
  }

  if (!matches) {
    throw new AuthenticationError('The service token is not valid');
  }

  await next();
}

/**
 * The tokens of the service, one per project.
 *
 * The entries are taken as they are: an entry that is not a token is the business of the project it
 * belongs to, and is judged when that project is called.
 *
 * @throws When the secret is not there or cannot be read at all: the service cannot answer for
 *   anybody
 */
function readServiceTokens(env: Env): Record<string, unknown> {
  const raw = env.SERVICE_TOKENS;

  if (!raw || !raw.trim()) {
    throw new ServiceUnavailableError('The service tokens are not configured');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new ServiceUnavailableError('The service tokens could not be read');
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new ServiceUnavailableError('The service tokens could not be read');
  }

  // The map has no prototype of its own, so a project cannot be named after one.
  const tokens: Record<string, unknown> = Object.create(null);
  for (const [projectId, token] of Object.entries(parsed as Record<string, unknown>)) {
    tokens[projectId] = token;
  }
  return tokens;
}

/**
 * The entry of a project in the map of the tokens, looked up as an own property.
 *
 * The prototype of the map is not the map: a project called "constructor" or "toString" has no
 * entry of its own.
 *
 * @param tokens - The tokens of the service, one per project
 * @param projectId - The project of the path
 * @returns The entry of the project, or nothing when it has none
 */
export function tokenOf(tokens: Record<string, unknown>, projectId: string): unknown {
  return Object.prototype.hasOwnProperty.call(tokens, projectId) ? tokens[projectId] : undefined;
}

/**
 * The bearer token of a call, or nothing.
 */
function bearerToken(header: string | undefined): string | null {
  const match = /^Bearer\s+(\S+)$/i.exec(header ?? '');
  return match ? match[1] : null;
}

/**
 * Whether the token that was given is the token that was expected.
 *
 * The two are compared by their digest, and the digests are compared in constant time: the answer does
 * not tell how much of the token was right.
 */
async function digestMatches(presented: string, expected: string): Promise<boolean> {
  const [given, wanted] = await Promise.all([sha256Hex(presented), sha256Hex(expected)]);
  return constantTimeEqual(given, wanted);
}

/**
 * Two digests, compared without saying where they differ.
 */
function constantTimeEqual(left: string, right: string): boolean {
  if (left.length !== right.length) return false;

  let difference = 0;
  for (let index = 0; index < left.length; index += 1) {
    difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return difference === 0;
}
