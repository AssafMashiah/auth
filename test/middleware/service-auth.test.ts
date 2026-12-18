import { afterEach, describe, expect, it, vi } from 'vitest';
import { serviceAuthMiddleware, tokenOf } from '../../src/middleware/service-auth';
import type { Env } from '../../src/types';

/**
 * The token of the service, in front of the account routes.
 *
 * The caller holds a token that belongs to the project in the path. A wrong token, a token of another
 * project and a call with no token at all are the same refusal, and the refusal says nothing about which
 * part was wrong.
 */

const PROJECT = 'calisthenics_care';
const TOKEN = 'the-service-token-of-the-project';
const OTHER_TOKEN = 'the-service-token-of-another-project';

function createContext(options: {
  header?: string | null;
  projectId?: string;
  env: Record<string, unknown>;
}) {
  return {
    env: options.env as unknown as Env,
    req: {
      header: (name: string) => (name === 'Authorization' ? options.header ?? undefined : undefined),
      param: (name: string) => (name === 'projectId' ? options.projectId : undefined),
    },
  } as any;
}

const envWith = (value: string | undefined): Record<string, unknown> =>
  (value === undefined ? {} : { SERVICE_TOKENS: value });

describe('service auth middleware', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it('lets the token of the project through', async () => {
    const next = vi.fn();
    const context = createContext({
      header: `Bearer ${TOKEN}`,
      projectId: PROJECT,
      env: envWith(JSON.stringify({ [PROJECT]: TOKEN })),
    });

    await serviceAuthMiddleware(context, next);

    expect(next).toHaveBeenCalledOnce();
  });

  it('refuses a call with no token', async () => {
    const next = vi.fn();
    const context = createContext({
      header: null,
      projectId: PROJECT,
      env: envWith(JSON.stringify({ [PROJECT]: TOKEN })),
    });

    await expect(serviceAuthMiddleware(context, next)).rejects.toMatchObject({ statusCode: 401 });
    expect(next).not.toHaveBeenCalled();
  });

  it('refuses a wrong token', async () => {
    const next = vi.fn();
    const context = createContext({
      header: 'Bearer the-wrong-token',
      projectId: PROJECT,
      env: envWith(JSON.stringify({ [PROJECT]: TOKEN })),
    });

    await expect(serviceAuthMiddleware(context, next)).rejects.toMatchObject({ statusCode: 401 });
    expect(next).not.toHaveBeenCalled();
  });

  it('refuses a call whose path names no project', async () => {
    const next = vi.fn();
    const context = createContext({
      header: `Bearer ${TOKEN}`,
      env: envWith(JSON.stringify({ undefined: TOKEN })),
    });

    await expect(serviceAuthMiddleware(context, next)).rejects.toMatchObject({ statusCode: 401 });
    expect(next).not.toHaveBeenCalled();
  });

  it('refuses the token of another project without saying whose token it was', async () => {
    const next = vi.fn();
    const context = createContext({
      header: `Bearer ${OTHER_TOKEN}`,
      projectId: PROJECT,
      env: envWith(JSON.stringify({ [PROJECT]: TOKEN, other_project: OTHER_TOKEN })),
    });

    const failure = await serviceAuthMiddleware(context, next).catch((error: any) => error);

    expect(failure).toMatchObject({ statusCode: 401 });
    // The answer says nothing about the other project, and never says a token.
    expect(String(failure.message)).not.toContain('other_project');
    expect(String(failure.message)).not.toContain(OTHER_TOKEN);
    expect(String(failure.message)).not.toContain(TOKEN);
    expect(next).not.toHaveBeenCalled();
  });

  it('refuses a project that has no token of its own', async () => {
    const next = vi.fn();
    const context = createContext({
      header: `Bearer ${TOKEN}`,
      projectId: 'another_project',
      env: envWith(JSON.stringify({ [PROJECT]: TOKEN })),
    });

    await expect(serviceAuthMiddleware(context, next)).rejects.toMatchObject({ statusCode: 401 });
    expect(next).not.toHaveBeenCalled();
  });

  it('does the same work whether or not the project has a token', async () => {
    const digest = vi.spyOn(globalThis.crypto.subtle, 'digest');
    const next = vi.fn();
    const context = createContext({
      header: `Bearer ${TOKEN}`,
      projectId: 'project_without_a_token',
      env: envWith(JSON.stringify({ [PROJECT]: TOKEN })),
    });

    await expect(serviceAuthMiddleware(context, next)).rejects.toMatchObject({ statusCode: 401 });

    // The token is compared even when there is nothing to compare it with, so a project without a
    // token cannot be told apart from a wrong token by how long the answer takes.
    expect(digest).toHaveBeenCalledTimes(2);
    expect(next).not.toHaveBeenCalled();
  });

  it('never takes a token from the prototype of the map', async () => {
    const next = vi.fn();

    for (const projectId of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
      const context = createContext({
        header: `Bearer ${TOKEN}`,
        projectId,
        env: envWith(JSON.stringify({ [PROJECT]: TOKEN })),
      });

      await expect(serviceAuthMiddleware(context, next)).rejects.toMatchObject({ statusCode: 401 });
    }

    expect(next).not.toHaveBeenCalled();
  });

  it('looks a project up as an own property only', () => {
    expect(tokenOf({}, 'constructor')).toBeUndefined();
    expect(tokenOf({}, '__proto__')).toBeUndefined();
    expect(tokenOf({ toString: 'a-token' }, 'toString')).toBe('a-token');
  });

  it('answers that the service is not there when the tokens are not configured', async () => {
    const next = vi.fn();
    const context = createContext({
      header: `Bearer ${TOKEN}`,
      projectId: PROJECT,
      env: envWith(undefined),
    });

    await expect(serviceAuthMiddleware(context, next)).rejects.toMatchObject({ statusCode: 503 });
    expect(next).not.toHaveBeenCalled();
  });

  it('answers that the service is not there when the tokens cannot be read', async () => {
    const next = vi.fn();
    const context = createContext({
      header: `Bearer ${TOKEN}`,
      projectId: PROJECT,
      env: envWith('{ not json'),
    });

    await expect(serviceAuthMiddleware(context, next)).rejects.toMatchObject({ statusCode: 503 });
    expect(next).not.toHaveBeenCalled();
  });

  it('answers that the service is not there when the tokens are not a map of tokens', async () => {
    const next = vi.fn();
    const context = createContext({
      header: `Bearer ${TOKEN}`,
      projectId: PROJECT,
      env: envWith(JSON.stringify(['a-token'])),
    });

    await expect(serviceAuthMiddleware(context, next)).rejects.toMatchObject({ statusCode: 503 });
    expect(next).not.toHaveBeenCalled();
  });

  it('answers that the service is not there when the entry of the project is not a token', async () => {
    const next = vi.fn();

    for (const entry of [42, null, {}, []]) {
      const context = createContext({
        header: `Bearer ${TOKEN}`,
        projectId: PROJECT,
        env: envWith(JSON.stringify({ [PROJECT]: entry })),
      });

      await expect(serviceAuthMiddleware(context, next)).rejects.toMatchObject({ statusCode: 503 });
    }

    expect(next).not.toHaveBeenCalled();
  });

  it('answers that the service is not there only for the project whose entry cannot be read', async () => {
    const next = vi.fn();
    const tokens = JSON.stringify({ [PROJECT]: TOKEN, project_with_a_broken_entry: 42 });

    const broken = createContext({
      header: `Bearer ${TOKEN}`,
      projectId: 'project_with_a_broken_entry',
      env: envWith(tokens),
    });
    await expect(serviceAuthMiddleware(broken, next)).rejects.toMatchObject({ statusCode: 503 });

    // The other project keeps working: one project's mistake is not everybody's outage.
    const working = createContext({
      header: `Bearer ${TOKEN}`,
      projectId: PROJECT,
      env: envWith(tokens),
    });
    await serviceAuthMiddleware(working, next);

    expect(next).toHaveBeenCalledOnce();
  });

  it('refuses a project whose entry is an empty string', async () => {
    const next = vi.fn();
    const context = createContext({
      header: `Bearer ${TOKEN}`,
      projectId: 'project_with_an_empty_entry',
      env: envWith(JSON.stringify({ project_with_an_empty_entry: '' })),
    });

    // The project has no token of its own, so any token that is given is a wrong one.
    await expect(serviceAuthMiddleware(context, next)).rejects.toMatchObject({ statusCode: 401 });
    expect(next).not.toHaveBeenCalled();
  });

  it('never writes the token down in the refusal', async () => {
    const next = vi.fn();
    const context = createContext({
      header: 'Bearer the-wrong-token',
      projectId: PROJECT,
      env: envWith(JSON.stringify({ [PROJECT]: TOKEN })),
    });

    const failure = await serviceAuthMiddleware(context, next).catch((error: any) => error);

    expect(String(failure.message)).not.toContain('the-wrong-token');
    // The whole error, in the form a log would carry it: the token may not be in it either.
    expect(String(failure)).not.toContain('the-wrong-token');
  });
});
