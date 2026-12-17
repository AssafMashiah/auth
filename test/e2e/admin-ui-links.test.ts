import { describe, expect, it } from 'vitest';
import app from '../../src/index';

/** Static assets the way Cloudflare serves them: /index.html is answered with a redirect to /. */
const ASSETS = {
  fetch: async (request: Request) => {
    const { pathname } = new URL(request.url);
    if (pathname === '/') return new Response('<div id="root"></div>', { headers: { 'Content-Type': 'text/html' } });
    if (pathname === '/index.html') return new Response(null, { status: 307, headers: { Location: '/' } });
    if (pathname === '/assets/app.js') return new Response('app', { headers: { 'Content-Type': 'text/javascript' } });
    return new Response('Not found', { status: 404 });
  },
};
const DB = { prepare: () => ({ first: async () => ({ 1: 1 }) }) };
const open = (path: string) =>
  app.fetch(new Request(`http://localhost${path}`), { ASSETS, DB } as any, { waitUntil() {}, passThroughOnException() {} } as any);

describe('links into the admin UI', () => {
  it.each([
    '/admin/',
    '/admin/login?signed_in=google',
    '/admin/login?error=google_no_admin',
    '/admin/setup?token=abc',
    '/admin/dashboard/projects/app_one',
  ])('opens the page at %s without a redirect, which would lose the path and the query', async (path) => {
    const response = await open(path);
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('id="root"');
  });

  it('still serves the files of the UI', async () => {
    expect(await (await open('/admin/assets/app.js')).text()).toBe('app');
  });
});
