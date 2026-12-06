import { describe, expect, it, vi } from 'vitest';
import { serviceAuthMiddleware } from '../../src/middleware/service-auth';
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

  it('never writes the token down in the refusal', async () => {
    const next = vi.fn();
    const context = createContext({
      header: 'Bearer the-wrong-token',
      projectId: PROJECT,
      env: envWith(JSON.stringify({ [PROJECT]: TOKEN })),
    });

    const failure = await serviceAuthMiddleware(context, next).catch((error: any) => error);

    expect(String(failure.message)).not.toContain('the-wrong-token');
    expect(JSON.stringify(failure)).not.toContain('the-wrong-token');
  });
});
