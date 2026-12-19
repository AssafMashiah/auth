import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import app from '../../src/index';

/** Static assets the way Cloudflare serves them: an index.html is answered with a redirect to its folder. */
const ASSETS = {
  fetch: async (request: Request) => {
    const { pathname } = new URL(request.url);
    if (pathname === '/site/') return new Response('<h1>The page</h1>', { headers: { 'Content-Type': 'text/html' } });
    if (pathname === '/site/style.css') return new Response('body {}', { headers: { 'Content-Type': 'text/css' } });
    if (pathname === '/site/index.html') return new Response(null, { status: 307, headers: { Location: '/site/' } });
    return new Response('Not found', { status: 404 });
  },
};
const prepare = vi.fn(() => { throw new Error('The page needs no database'); });
const open = (path: string) =>
  app.fetch(new Request(`https://buildingis.art${path}`), { ASSETS, DB: { prepare } } as any, { waitUntil() {}, passThroughOnException() {} } as any);

describe('the public page', () => {
  it('is served at /auth/ with its files', async () => {
    expect(await (await open('/auth/')).text()).toContain('The page');
    expect((await open('/auth/?ref=mail')).status).toBe(200);
    const css = await open('/auth/style.css');
    expect(css.headers.get('Content-Type')).toBe('text/css');
  });

  it.each(['/auth', '/auth/index.html'])('leads %s to /auth/, where the links of the page work', async (path) => {
    const response = await open(path);
    expect(response.status).toBe(302);
    expect(response.headers.get('Location')).toBe('/auth/');
  });

  it('answers 404 for a file it does not have', async () => {
    expect((await open('/auth/nothing.png')).status).toBe(404);
    expect((await open('/auth/../admin.txt')).status).toBe(404);
  });

  it('asks the database for nothing', async () => {
    await open('/auth/');
    expect(prepare).not.toHaveBeenCalled();
  });
});

describe('the address of the public page', () => {
  const config = readFileSync(new URL('../../wrangler.toml', import.meta.url), 'utf8');
  const patterns = [...config.matchAll(/^\s*\{ pattern = "([^"]+)"/gm)].map((match) => match[1]);

  it('takes /auth of buildingis.art and leaves the rest of that site alone', () => {
    expect(patterns).toEqual([
      'auth.buildingis.art',
      'buildingis.art/auth', 'buildingis.art/auth/*',
      'www.buildingis.art/auth', 'www.buildingis.art/auth/*',
    ]);
  });

  it('is built with the admin, so every deploy has it', () => {
    const admin = JSON.parse(readFileSync(new URL('../../admin/package.json', import.meta.url), 'utf8'));
    expect(admin.scripts.build).toContain('build-site.mjs');
  });
});
