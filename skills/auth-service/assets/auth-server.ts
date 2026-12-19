/**
 * Sign-in for the server of a web app. It keeps the session in cookies that scripts cannot read. It has no
 * dependencies, and works wherever a route gets a standard Request and returns a Response.
 *
 *   GET  /auth/google, /auth/github, ...  start(request, 'google')
 *   GET  /auth/callback                   callback(request)
 *   POST /auth/session                    session(request)
 *   POST /auth/sign-out                   signOut(request)
 *   everywhere else                       user(request)
 */
export interface AuthServerConfig {
  /** The address of the service, AUTH_URL in the env file. */
  url: string;
  /** The project, AUTH_PROJECT_ID in the env file. */
  project: string;
  /** The address of the app, for a server that sees another one, such as one behind a proxy. */
  origin?: string;
  /** Where a provider returns to. It has to be a redirect URL of the project. */
  callbackPath?: string;
  /** Where somebody goes when a provider sign-in did not work, with ?error=cancelled or ?error=failed. */
  signInPath?: string;
  /** Only false on http://localhost, for browsers that drop secure cookies there. */
  secure?: boolean;
}

export interface Member {
  id: string;
  email: string;
  displayName: string | null;
  emailVerified: boolean;
}

const ACCESS = 'auth_access';
const REFRESH = 'auth_refresh';
const FLOW = 'auth_flow';
/** The longest life that the service gives a refresh token. The service ends it earlier. */
const MONTH = 30 * 24 * 60 * 60;

function cookiesOf(headers: Headers): Map<string, string> {
  const pairs = (headers.get('cookie') ?? '').split(/;\s*/).filter((pair) => pair.includes('='));
  return new Map(pairs.map((pair) => [pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1)]));
}

export function createAuthServer(config: AuthServerConfig) {
  const { url, project, callbackPath = '/auth/callback', signInPath = '/sign-in', secure = true } = config;
  const base = `${url.replace(/\/+$/, '')}/api/auth/${encodeURIComponent(project)}`;

  const cookie = (name: string, value: string, seconds: number) =>
    `${name}=${value}; Path=/; Max-Age=${seconds}; HttpOnly; ${secure ? 'Secure; ' : ''}SameSite=Lax`;
  const drop = (name: string) => cookie(name, '', 0);
  const signedIn = (tokens: { accessToken: string; refreshToken: string }) =>
    [cookie(ACCESS, tokens.accessToken, MONTH), cookie(REFRESH, tokens.refreshToken, MONTH)];
  const signedOut = () => [drop(ACCESS), drop(REFRESH)];

  const appOrigin = (request: Request) => config.origin ?? new URL(request.url).origin;

  function answer(status: number, setCookies: string[] = [], location?: string): Response {
    const headers = new Headers({ 'Cache-Control': 'no-store', ...(location && { Location: location }) });
    for (const line of setCookies) headers.append('Set-Cookie', line);
    return new Response(null, { status, headers });
  }

  /** The data of an answer, or null when the service says that the credential is no good. */
  async function ask<T>(path: string, init: RequestInit): Promise<T | null> {
    const response = await fetch(`${base}${path}`, { ...init, cache: 'no-store' });
    const body = (await response.json().catch(() => null)) as { success?: boolean; data?: T } | null;
    if (response.ok && body?.success) return body.data as T;
    if (response.status >= 400 && response.status < 500 && response.status !== 429) return null;
    throw new Error(`The auth service answered ${response.status}`);
  }

  const post = (body: object): RequestInit => ({
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const refresh = (refreshToken: string) => ask<{ accessToken: string; refreshToken: string }>('/refresh', post({ refreshToken }));
  const me = (accessToken: string) => ask<Member>('/me', { headers: { Authorization: `Bearer ${accessToken}` } });

  /** A path of this app, whatever the query says. */
  function localPath(next: string | null, origin: string): string {
    if (!next || !URL.canParse(next, origin)) return '/';
    const target = new URL(next, origin);
    return target.origin === origin ? `${target.pathname}${target.search}` : '/';
  }

  return {
    /**
     * Who is signed in, or null. Throws when the service does not answer, so that an outage signs nobody out.
     *
     * Send `setCookies` with the response, because a refresh token works once. `requestHeaders` are the headers of
     * this request with the new cookies, for a proxy that runs in front of the pages.
     */
    async user(request: { headers: Headers }): Promise<{ user: Member | null; setCookies: string[]; requestHeaders: Headers }> {
      const cookies = cookiesOf(request.headers);
      const access = cookies.get(ACCESS);
      const current = cookies.get(REFRESH);
      const requestHeaders = new Headers(request.headers);

      const known = access ? await me(access) : null;
      if (known) return { user: known, setCookies: [], requestHeaders };
      if (!access && !current) return { user: null, setCookies: [], requestHeaders };

      const tokens = current ? await refresh(current) : null;
      const user = tokens ? await me(tokens.accessToken) : null;
      cookies.delete(ACCESS);
      cookies.delete(REFRESH);
      if (tokens && user) cookies.set(ACCESS, tokens.accessToken).set(REFRESH, tokens.refreshToken);
      requestHeaders.set('cookie', [...cookies].map(([name, value]) => `${name}=${value}`).join('; '));
      return { user, setCookies: tokens && user ? signedIn(tokens) : signedOut(), requestHeaders };
    },

    /**
     * Take over a session that the browser just got with a password. The page posts { refreshToken }.
     * The token is exchanged at the service, so a made-up one never becomes a cookie.
     */
    async session(request: Request): Promise<Response> {
      // Another site could sign somebody in to an account that is not theirs.
      if (request.headers.get('origin') !== appOrigin(request)) return answer(403);
      const body = (await request.json().catch(() => null)) as { refreshToken?: unknown } | null;
      const tokens = typeof body?.refreshToken === 'string' ? await refresh(body.refreshToken) : null;
      return tokens ? answer(200, signedIn(tokens)) : answer(401);
    },

    async signOut(request: Request): Promise<Response> {
      if (request.headers.get('origin') !== appOrigin(request)) return answer(403);
      const refreshToken = cookiesOf(request.headers).get(REFRESH);
      if (refreshToken) await ask('/logout', post({ refreshToken }));
      return answer(204, signedOut());
    },

    /** Send the browser to a provider. `?next=/path` says where to go afterwards. */
    async start(request: Request, provider: string): Promise<Response> {
      const origin = appOrigin(request);
      const failed = () => answer(302, [], `${origin}${signInPath}?error=failed`);
      const query = new URLSearchParams({ redirect_uri: `${origin}${callbackPath}` });
      const response = await fetch(`${base}/oauth/${encodeURIComponent(provider)}?${query}`, { cache: 'no-store' }).catch(() => null);
      const data = response?.ok ? ((await response.json()) as { data: { authUrl: string; state: string } }).data : null;
      // The service ties a sign-in to one browser with a cookie. It would not reach an app on another domain, so
      // this server keeps it for the browser.
      const browser = response?.headers.getSetCookie().find((line) => line.startsWith('oauth_session='))?.split(';')[0];
      if (!data || !browser) return failed();
      const flow = { provider, state: data.state, browser, next: localPath(new URL(request.url).searchParams.get('next'), origin) };
      return answer(302, [cookie(FLOW, encodeURIComponent(JSON.stringify(flow)), 600)], data.authUrl);
    },

    /** Finish the sign-in when the provider sends the browser back. */
    async callback(request: Request): Promise<Response> {
      const origin = appOrigin(request);
      const back = (error: string) => answer(302, [drop(FLOW)], `${origin}${signInPath}?error=${error}`);
      const query = new URL(request.url).searchParams;
      let flow: { provider: string; state: string; browser: string; next: string };
      try {
        flow = JSON.parse(decodeURIComponent(cookiesOf(request.headers).get(FLOW) ?? ''));
      } catch {
        return back('failed');
      }
      if (!flow?.state || query.get('state') !== flow.state) return back('failed');
      if (query.get('error')) return back(query.get('error') === 'access_denied' ? 'cancelled' : 'failed');

      const finish = new URLSearchParams({ code: query.get('code') ?? '', state: flow.state, redirect_uri: `${origin}${callbackPath}` });
      const tokens = await ask<{ accessToken: string; refreshToken: string }>(
        `/oauth/${encodeURIComponent(flow.provider)}/callback?${finish}`, { headers: { Cookie: flow.browser } },
      ).catch(() => null);
      if (!tokens) return back('failed');
      return answer(302, [drop(FLOW), ...signedIn(tokens)], `${origin}${localPath(flow.next, origin)}`);
    },
  };
}
