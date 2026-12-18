/** An API token as the API shows it. The value is only in the answer that created it. */
export interface ApiToken {
  id: string;
  adminUserId: string;
  name: string;
  scope: 'read' | 'write';
  projectId: string | null;
  expiresAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

export interface NewApiToken {
  name: string;
  scope: ApiToken['scope'];
  projectId?: string;
  expiresInDays: number;
}

export type TokenState = 'active' | 'expiring' | 'expired' | 'revoked';

const EXPIRING_MS = 14 * 86400_000;

export function tokenState(token: Pick<ApiToken, 'expiresAt' | 'revokedAt'>, now = Date.now()): TokenState {
  if (token.revokedAt) return 'revoked';
  const left = Date.parse(token.expiresAt) - now;
  if (left <= 0) return 'expired';
  return left <= EXPIRING_MS ? 'expiring' : 'active';
}

export const EXPIRY_CHOICES = [
  { days: 30, label: '30 days' },
  { days: 90, label: '90 days' },
  { days: 180, label: '6 months' },
  { days: 365, label: '1 year' },
];

/** The environment variable that holds the token on the machine of the agent. */
export const TOKEN_VARIABLE = 'AUTH_MCP_TOKEN';

/** The .mcp.json of another project. It names the variable and not the token, so it can be committed. */
export function mcpConfig(origin: string): string {
  return JSON.stringify(
    {
      mcpServers: {
        auth: {
          type: 'http',
          url: `${origin}/mcp`,
          headers: { Authorization: `Bearer \${${TOKEN_VARIABLE}}` },
        },
      },
    },
    null,
    2,
  );
}
