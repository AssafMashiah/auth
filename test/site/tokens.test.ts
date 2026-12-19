import { describe, expect, it } from 'vitest';
import { checkToken, issueToken, makeProjects } from '../../site/tokens.js';
import { JWTService } from '../../src/services/jwt-service';

const dana = { id: 'a1b2c3', email: 'dana@example.com' };
const service = new JWTService();

describe('the demo of the public page', () => {
  it('has three projects, each with its own id, user table and secret', () => {
    const projects = makeProjects();
    expect(projects).toHaveLength(3);
    for (const key of ['id', 'table', 'secret'] as const) {
      expect(new Set(projects.map((project) => project[key])).size).toBe(3);
    }
    for (const { id, table } of projects) expect(table).toBe(`${id}_users`);
  });

  it('makes new secrets for each visit', () => {
    expect(makeProjects()[0].secret).not.toBe(makeProjects()[0].secret);
  });

  it('makes a token that the service accepts', async () => {
    const [project] = makeProjects();
    const token = await issueToken(project, dana);
    const payload = await service.verifyAccessToken(token, project.secret);
    expect(payload).toMatchObject({ sub: dana.id, email: dana.email, projectId: project.id });
    expect(payload.exp - payload.iat).toBe(3600);
  });

  it('accepts a token that the service makes', async () => {
    const [project] = makeProjects();
    const token = await service.generateAccessToken(
      { id: project.id, jwtSecret: project.secret, jwtAlgorithm: 'HS256', jwtExpirySeconds: 60 } as any,
      dana.id,
      dana.email,
    );
    expect(await checkToken(token, project)).toBe(true);
  });

  it('refuses the token of another project, as the service does', async () => {
    const [one, ...others] = makeProjects();
    const token = await issueToken(one, dana);
    expect(await checkToken(token, one)).toBe(true);
    for (const other of others) {
      expect(await checkToken(token, other)).toBe(false);
      await expect(service.verifyAccessToken(token, other.secret)).rejects.toThrow('Invalid or expired token');
    }
  });

  it('refuses a token that ran out, was changed or is no token at all', async () => {
    const [project] = makeProjects();
    const old = await issueToken(project, dana, Date.now() - 3601 * 1000);
    expect(await checkToken(old, project)).toBe(false);

    const [head, , signature] = (await issueToken(project, dana)).split('.');
    const claims = btoa(JSON.stringify({ sub: 'someone-else', exp: 9999999999 })).replace(/=+$/, '');
    expect(await checkToken(`${head}.${claims}.${signature}`, project)).toBe(false);
    for (const nonsense of ['', 'nonsense', 'a.b.c', '%.%.%']) expect(await checkToken(nonsense, project)).toBe(false);
  });
});
