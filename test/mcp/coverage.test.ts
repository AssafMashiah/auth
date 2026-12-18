import { describe, expect, it } from 'vitest';
import app from '../../src/index';
import { requireBrowserSession } from '../../src/middleware/admin-auth';
import { ROUTES_WITHOUT_TOOL, ROUTE_TOOLS } from '../../src/mcp/tools';

/** Two routes are the same when they differ only in what they call their parameters. */
const key = (method: string, path: string) => `${method} ${path.replace(/:\w+/g, ':')}`;

const api = app.routes.filter(route => route.method !== 'ALL' && route.path.startsWith('/api/'));
const routes = new Set(api.map(route => key(route.method, route.path)));
const tools = ROUTE_TOOLS.map(tool => key(tool.method, tool.path));
const without = ROUTES_WITHOUT_TOOL.map(route => key(route.method, route.path));

describe('the MCP tools and the routes of the service', () => {
  it('has a tool, or a written reason for none, for every route', () => {
    const decided = new Set([...tools, ...without]);
    const undecided = [...routes].filter(route => !decided.has(route));
    expect(undecided, 'Add these routes to ROUTE_TOOLS or ROUTES_WITHOUT_TOOL in src/mcp/tools.ts').toEqual([]);
  });

  it('names no route that is gone', () => {
    expect([...tools, ...without].filter(route => !routes.has(route))).toEqual([]);
  });

  it('decides once for each route', () => {
    const all = [...tools, ...without];
    expect(all.filter((route, index) => all.indexOf(route) !== index)).toEqual([]);
  });

  it('offers no route that refuses API tokens', () => {
    const browserOnly = api
      .filter(route => route.handler === requireBrowserSession)
      .map(route => key(route.method, route.path));
    expect(browserOnly.length).toBeGreaterThan(0);
    expect(browserOnly.filter(route => tools.includes(route))).toEqual([]);
  });

  it('gives a reason for every route that is left out', () => {
    expect(ROUTES_WITHOUT_TOOL.filter(route => route.reason.trim().length < 10)).toEqual([]);
  });

  it('uses unique names that every client accepts', () => {
    const names = ROUTE_TOOLS.map(tool => tool.name);
    expect(new Set(names).size).toBe(names.length);
    expect(names.filter(name => !/^[a-z][a-z0-9_]{2,47}$/.test(name))).toEqual([]);
  });

  it('asks for every parameter of the path', () => {
    for (const tool of ROUTE_TOOLS) {
      for (const [, name] of tool.path.matchAll(/:(\w+)/g)) {
        expect(tool.input.shape, `${tool.name} needs ${name}`).toHaveProperty(name);
        expect(tool.input.shape[name].safeParse(undefined).success, `${tool.name}: ${name} is required`).toBe(false);
      }
    }
  });
});
