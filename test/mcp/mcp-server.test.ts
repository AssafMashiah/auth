import type { DatabaseSync } from 'node:sqlite';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import app from '../../src/index';
import type { Env } from '../../src/types';
import { ROUTE_TOOLS } from '../../src/mcp/tools';
import { adminApi, insertAdmin } from '../helpers/admin-api';
import { d1, insertProject, migratedDatabase } from '../helpers/sqlite-d1';

const ENDPOINT = 'https://auth.example.com/mcp';

describe('the MCP server', () => {
  let sqlite: DatabaseSync;
  let env: Env;
  const clients: Client[] = [];
  const api = adminApi(() => env);

  const token = async (admin: string, body: Record<string, unknown> = {}) => {
    const response = await api.asSession(admin, 'POST', '/tokens', { name: 'agent', scope: 'write', ...body });
    return ((await response.json()) as any).data.token as string;
  };

  const connect = async (value: string) => {
    const client = new Client({ name: 'test-agent', version: '1.0.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(ENDPOINT), {
      requestInit: { headers: { Authorization: `Bearer ${value}` } },
      fetch: async (url, init) => app.fetch(new Request(url, init as RequestInit), env),
    }));
    clients.push(client);
    return client;
  };

  const names = async (client: Client) => (await client.listTools()).tools.map(tool => tool.name);

  const call = async (client: Client, name: string, args: Record<string, unknown> = {}) => {
    const result = (await client.callTool({ name, arguments: args })) as any;
    const text = result.content[0].text as string;
    let body: any;
    try { body = JSON.parse(text); } catch { body = undefined; }
    return { isError: Boolean(result.isError), text, body };
  };

  const post = (headers: Record<string, string>, body: unknown = { jsonrpc: '2.0', id: 1, method: 'tools/list' }) =>
    app.fetch(new Request(ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...headers },
      body: JSON.stringify(body),
    }), env);

  beforeEach(async () => {
    sqlite = migratedDatabase();
    insertProject(sqlite, 'app_one', 'App One');
    insertProject(sqlite, 'app_two', 'App Two');
    await insertAdmin(sqlite, 'root', 'super_admin');
    await insertAdmin(sqlite, 'reader', 'viewer');
    await insertAdmin(sqlite, 'editor', 'admin');
    env = {
      DB: d1(sqlite),
      ENCRYPTION_KEY: 'fixture-encryption-key-32-chars!',
      CLIENT_ORIGINS: 'https://app.example.com',
    } as unknown as Env;
  });

  afterEach(async () => {
    await Promise.all(clients.splice(0).map(client => client.close()));
    vi.restoreAllMocks();
    sqlite.close();
  });

  describe('letting a caller in', () => {
    it('refuses a call without a token, and says which credential it wants', async () => {
      const response = await post({});
      expect(response.status).toBe(401);
      expect(response.headers.get('WWW-Authenticate')).toMatch(/^Bearer/);
    });

    it('refuses a wrong, an expired and a revoked token', async () => {
      expect((await post({ Authorization: 'Bearer aat_wrong' })).status).toBe(401);
      const value = await token('root');
      sqlite.prepare('UPDATE admin_api_tokens SET expires_at = ?').run(new Date(Date.now() - 1000).toISOString());
      expect((await post({ Authorization: `Bearer ${value}` })).status).toBe(401);
      const other = await token('root');
      sqlite.prepare('UPDATE admin_api_tokens SET revoked_at = ?').run(new Date().toISOString());
      expect((await post({ Authorization: `Bearer ${other}` })).status).toBe(401);
    });

    it('never accepts the cookie of a signed-in admin', async () => {
      const response = await post({ Cookie: 'admin_session=root-session; admin_csrf=csrf', 'X-CSRF-Token': 'csrf' });
      expect(response.status).toBe(401);
    });

    it('refuses a call that comes from another web page', async () => {
      const value = await token('root');
      const from = (Origin: string) => post({ Authorization: `Bearer ${value}`, Origin });
      expect((await from('https://evil.example')).status).toBe(403);
      expect((await from('https://auth.example.com')).status).not.toBe(403);
    });

    it('answers a client of the older protocol', async () => {
      const response = await post({ Authorization: `Bearer ${await token('root')}` }, {
        jsonrpc: '2.0', id: 1, method: 'initialize',
        params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'old', version: '1' } },
      });
      expect(response.status).toBe(200);
      expect(await response.text()).toContain('"protocolVersion":"2025-06-18"');
    });
  });

  describe('listing the tools', () => {
    it('offers every tool to a write token', async () => {
      const listed = await names(await connect(await token('root')));
      expect(listed.sort()).toEqual([...ROUTE_TOOLS.map(tool => tool.name), 'get_integration_guide'].sort());
    });

    it('shows an admin of a tenant only the tools for their own projects', async () => {
      sqlite.exec(`INSERT INTO tenants (id, name) VALUES ('acme', 'Acme')`);
      sqlite.exec(`UPDATE admin_users SET tenant_id = 'acme' WHERE id = 'editor'`);
      const listed = await names(await connect(await token('editor')));
      expect(listed).toEqual(expect.arrayContaining(['create_project', 'set_oauth_provider', 'list_audit_logs', 'member_login']));
      for (const name of ['list_tenants', 'list_admin_users', 'list_email_providers', 'get_settings']) expect(listed).not.toContain(name);
    });

    it('offers only reading tools to a read token, and marks them so', async () => {
      const { tools } = await (await connect(await token('root', { scope: 'read' }))).listTools();
      expect(tools.map(tool => tool.name)).toContain('list_projects');
      expect(tools.map(tool => tool.name)).not.toContain('create_project');
      expect(tools.map(tool => tool.name)).not.toContain('member_register');
      expect(tools.every(tool => tool.annotations?.readOnlyHint === true)).toBe(true);
    });

    it('marks what destroys', async () => {
      const { tools } = await (await connect(await token('root'))).listTools();
      const hint = (name: string) => tools.find(tool => tool.name === name)?.annotations;
      expect(hint('delete_project')).toMatchObject({ readOnlyHint: false, destructiveHint: true });
      expect(hint('create_project')).toMatchObject({ readOnlyHint: false, destructiveHint: false });
    });

    it('shows a project token exactly the admin tools the API lets it use', async () => {
      const value = await token('root', { projectId: 'app_one' });
      const listed = await names(await connect(value));
      vi.spyOn(console, 'error').mockImplementation(() => {});

      for (const tool of ROUTE_TOOLS.filter(each => each.path.startsWith('/api/admin/'))) {
        const path = tool.path.replace('/api/admin', '').replace(':projectId', 'app_one').replace(/:\w+/g, 'x');
        const response = await api.asToken(value, tool.method, path, tool.method === 'GET' ? undefined : {});
        const refused = ((await response.json()) as any).error === 'This token is limited to one project';
        expect(listed.includes(tool.name), tool.name).toBe(!refused);
      }
    });

    it('does not promise to announce changes, because a deploy ends the server that would', async () => {
      const client = await connect(await token('root'));
      expect(client.getServerCapabilities()?.tools?.listChanged).not.toBe(true);
    });
  });

  describe('calling a tool', () => {
    it('reads', async () => {
      const { body } = await call(await connect(await token('root')), 'list_projects', { search: 'One' });
      expect(body.data.map((project: any) => project.id)).toEqual(['app_one']);
      expect(JSON.stringify(body)).not.toContain('jwt-secret');
    });

    it('writes, and the audit log names the token', async () => {
      const client = await connect(await token('root'));
      const { isError } = await call(client, 'update_project', { projectId: 'app_one', description: 'from an agent' });
      expect(isError).toBe(false);
      expect(sqlite.prepare(`SELECT description FROM projects WHERE id = 'app_one'`).get())
        .toEqual({ description: 'from an agent' });
      const rows = sqlite.prepare(`SELECT event_data FROM audit_logs WHERE event_data LIKE '%api_token_call%'`).all() as any[];
      expect(rows).toHaveLength(1);
      expect(JSON.parse(rows[0].event_data)).toMatchObject({
        tokenName: 'agent', method: 'PUT', path: '/api/admin/projects/app_one', status: 200,
      });
    });

    it('keeps the address of the caller in the audit log', async () => {
      const value = await token('root');
      const response = await post({ Authorization: `Bearer ${value}`, 'cf-connecting-ip': '203.0.113.9' }, {
        jsonrpc: '2.0', id: 1, method: 'tools/call',
        params: { name: 'update_project', arguments: { projectId: 'app_one', description: 'x' } },
      });
      // The answer is a stream: the call is over when it has been read.
      expect(await response.text()).toContain('"result"');
      const row = sqlite.prepare(`SELECT ip_address FROM audit_logs WHERE event_data LIKE '%api_token_call%'`).get();
      expect(row).toEqual({ ip_address: '203.0.113.9' });
    });

    it('tells the agent why the service refused', async () => {
      const client = await connect(await token('root'));
      const missing = await call(client, 'get_project', { projectId: 'nope' });
      expect(missing).toMatchObject({ isError: true });
      expect(missing.text).toContain('Project not found');
    });

    it('never does more than the role of the owner', async () => {
      const result = await call(await connect(await token('reader')), 'create_project', { name: 'App Three' });
      expect(result.isError).toBe(true);
      expect(result.text).toContain('Insufficient permissions');
      expect(sqlite.prepare('SELECT COUNT(*) AS n FROM projects').get()).toEqual({ n: 2 });
    });

    it('refuses an argument it does not know instead of dropping it', async () => {
      const client = await connect(await token('root'));
      const result = await client
        .callTool({ name: 'update_project', arguments: { projectId: 'app_one', descripton: 'typo' } })
        .catch(error => ({ isError: true, error })) as any;
      expect(result.isError).toBe(true);
    });

    it('keeps an id inside its own part of the path', async () => {
      const client = await connect(await token('root', { projectId: 'app_one' }));
      const result = await call(client, 'get_user', { projectId: 'app_one', userId: '../../app_two' });
      expect(result.isError).toBe(true);
      expect(result.text).not.toContain('App Two');
      for (const projectId of ['..', '.', 'app_one/../app_two']) {
        expect((await call(client, 'get_project', { projectId })).isError).toBe(true);
      }
    });

    it('creates a project with its site and its redirect addresses', async () => {
      const client = await connect(await token('root'));
      const redirectUrls = ['https://new.example.com/callback'];
      const { body } = await call(client, 'create_project', { name: 'New App', siteUrl: 'https://new.example.com', redirectUrls });
      expect(body.data).toMatchObject({ id: 'new_app', siteUrl: 'https://new.example.com', redirectUrls });
      const read = await call(client, 'get_project', { projectId: 'new_app' });
      expect(read.body.data).toMatchObject({ siteUrl: 'https://new.example.com', redirectUrls });
    });

    it('sends the settings as they are', async () => {
      const client = await connect(await token('root'));
      const { body } = await call(client, 'update_settings', { settings: { theme: 'dark' } });
      expect(body.data.theme).toBe('dark');
    });

    it('writes an email template of a project', async () => {
      const client = await connect(await token('root', { projectId: 'app_one' }));
      const { body } = await call(client, 'set_project_email_template', {
        projectId: 'app_one', type: 'welcome', subject: 'Hello', bodyHtml: '<p>Hello</p>',
      });
      expect(body.data).toMatchObject({ projectId: 'app_one', type: 'welcome', subject: 'Hello' });
    });
  });

  describe('acting as a member of a project', () => {
    const member = { email: 'ann@example.com', password: 'Password123' };

    it('registers, signs in and reads the account with the token of the member', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const client = await connect(await token('root', { projectId: 'app_one' }));
      expect((await call(client, 'member_register', { projectId: 'app_one', ...member })).isError).toBe(false);
      const { body } = await call(client, 'member_login', { projectId: 'app_one', ...member });
      const me = await call(client, 'member_me', { projectId: 'app_one', accessToken: body.data.accessToken });
      expect(me.body.data.email).toBe(member.email);
    });

    it('stays inside the project of the token', async () => {
      const client = await connect(await token('root', { projectId: 'app_one' }));
      const result = await call(client, 'member_register', { projectId: 'app_two', ...member });
      expect(result).toMatchObject({ isError: true });
      expect(result.text).toContain('limited to one project');
      expect(sqlite.prepare('SELECT COUNT(*) AS n FROM app_two_users').get()).toEqual({ n: 0 });
    });
  });

  describe('the integration guide', () => {
    it('says where the project is, what it lacks and which routes the app calls', async () => {
      const client = await connect(await token('root', { scope: 'read', projectId: 'app_one' }));
      const { body } = await call(client, 'get_integration_guide', { projectId: 'app_one' });
      expect(body.project).toMatchObject({ id: 'app_one', siteUrl: 'https://app.example.com' });
      expect(body.baseUrl).toBe('https://auth.example.com/api/auth/app_one');
      expect(body.missing.join(' ')).toContain('No sign-in provider');

      const route = (path: string) => body.routes.find((each: any) => each.path === path);
      expect(route('/login')).toMatchObject({ method: 'POST', credential: 'none' });
      expect(Object.keys(route('/login').body.properties)).toEqual(['email', 'password', 'deviceName']);
      expect(route('/me')).toMatchObject({ method: 'GET', credential: 'access token of the member' });
      expect(route('/oauth/:provider').purpose).toContain('browser');
      expect(JSON.stringify(body)).not.toContain('jwt-secret');
    });

    it('warns when the web app may not call the service from a browser', async () => {
      env.CLIENT_ORIGINS = 'https://other.example.com';
      const client = await connect(await token('root'));
      const { body } = await call(client, 'get_integration_guide', { projectId: 'app_one' });
      expect(body.missing.join(' ')).toContain('webOrigins');
    });

    it('counts the web origins of the project itself', async () => {
      env.CLIENT_ORIGINS = 'https://other.example.com';
      sqlite.prepare("UPDATE projects SET web_origins = ? WHERE id = 'app_one'").run('["https://app.example.com"]');
      const { body } = await call(await connect(await token('root')), 'get_integration_guide', { projectId: 'app_one' });
      expect(body.missing.join(' ')).not.toContain('webOrigins');
      expect(body.project.webOrigins).toEqual(['https://app.example.com']);
    });

    it('refuses a project that is not there', async () => {
      const result = await call(await connect(await token('root')), 'get_integration_guide', { projectId: 'nope' });
      expect(result).toMatchObject({ isError: true });
    });

    it('still answers a viewer, who may not read the providers', async () => {
      const { body, isError } = await call(await connect(await token('reader')), 'get_integration_guide', { projectId: 'app_one' });
      expect(isError).toBe(false);
      expect(body.providers).toBeNull();
    });
  });

  describe('a client of the 2026 protocol', () => {
    const MODERN = '2026-07-28';
    const envelope = {
      'io.modelcontextprotocol/protocolVersion': MODERN,
      'io.modelcontextprotocol/clientInfo': { name: 'modern-agent', version: '1' },
      'io.modelcontextprotocol/clientCapabilities': {},
    };

    const modern = async (value: string | null, method: string, params: Record<string, unknown> = {}) => {
      const headers: Record<string, string> = { 'MCP-Protocol-Version': MODERN, 'Mcp-Method': method };
      if (value) headers.Authorization = `Bearer ${value}`;
      if (method === 'tools/call') headers['Mcp-Name'] = params.name as string;
      const response = await post(headers, { jsonrpc: '2.0', id: 1, method, params: { ...params, _meta: envelope } });
      const text = await response.text();
      const line = text.startsWith('{') ? text : text.split('\n').find(each => each.startsWith('data: {'))?.slice(6);
      return { status: response.status, body: line ? JSON.parse(line) : undefined };
    };

    const tools = async (value: string) =>
      ((await modern(value, 'tools/list')).body.result.tools as { name: string }[]).map(tool => tool.name).sort();

    it('finds the server without the older handshake', async () => {
      const { status, body } = await modern(await token('root', { scope: 'read' }), 'server/discover');
      expect(status).toBe(200);
      expect(body.result.supportedVersions).toContain(MODERN);
      expect(body.result.capabilities.tools).toBeDefined();
    });

    it('sees the same tools as a client of the older protocol', async () => {
      for (const scope of ['read', 'write']) {
        const value = await token('root', { scope });
        expect(await tools(value), scope).toEqual((await names(await connect(value))).sort());
      }
    });

    it('calls a tool with the token it sent', async () => {
      const { status, body } = await modern(await token('root', { scope: 'read' }), 'tools/call', {
        name: 'whoami', arguments: {},
      });
      expect(status).toBe(200);
      expect(body.result.isError ?? false).toBe(false);
      expect(body.result.content[0].text).toContain('"scope":"read"');
    });

    it('is refused a writing tool on a read token', async () => {
      const { body } = await modern(await token('root', { scope: 'read' }), 'tools/call', {
        name: 'create_project', arguments: { id: 'app_three', name: 'App Three' },
      });
      expect(JSON.stringify(body)).toMatch(/create_project not found/);
      expect(sqlite.prepare("SELECT id FROM projects WHERE id = 'app_three'").get()).toBeUndefined();
    });

    it('is refused without a token and after the token is revoked', async () => {
      expect((await modern(null, 'tools/list')).status).toBe(401);
      const value = await token('root');
      expect((await modern(value, 'tools/list')).status).toBe(200);
      sqlite.prepare('UPDATE admin_api_tokens SET revoked_at = ?').run(new Date().toISOString());
      expect((await modern(value, 'tools/list')).status).toBe(401);
    });
  });
});
