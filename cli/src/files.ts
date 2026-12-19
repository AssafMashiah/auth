import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { CliError } from './errors.ts';

export function readIfThere(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw new CliError(`Could not read ${path}`);
  }
}

/** The JSON object in a file, or an empty one when there is no file. A file that is something else stays as it is. */
export function jsonObject(path: string): Record<string, any> {
  const text = readIfThere(path);
  if (text === undefined) return {};
  try {
    const content = JSON.parse(text);
    if (content && typeof content === 'object' && !Array.isArray(content)) return content;
  } catch { /* Told below. */ }
  throw new CliError(`${path} is not plain JSON, so it was left alone. Change it by hand.`);
}

export function write(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

export const CLIENTS = ['claude', 'cursor'] as const;
export type Client = (typeof CLIENTS)[number];
export const MCP_TOKEN = 'AUTH_MCP_TOKEN';

/** Where a coding agent looks for the servers of a project, and how it writes one whose token is in a variable. */
export const mcpPath = (cwd: string, client: Client) => join(cwd, client === 'cursor' ? '.cursor/mcp.json' : '.mcp.json');

export const mcpEntry = (url: string, client: Client) => (client === 'cursor'
  ? { url: `${url}/mcp`, headers: { Authorization: `Bearer \${env:${MCP_TOKEN}}` } }
  : { type: 'http', url: `${url}/mcp`, headers: { Authorization: `Bearer \${${MCP_TOKEN}}` } });

/** The config with our server in it, or without it. Everything else in the file stays. */
export function withServer(config: Record<string, any>, entry?: object): string {
  const { auth: _ours, ...others } = config.mcpServers ?? {};
  return `${JSON.stringify({ ...config, mcpServers: { ...others, ...(entry && { auth: entry }) } }, null, 2)}\n`;
}
