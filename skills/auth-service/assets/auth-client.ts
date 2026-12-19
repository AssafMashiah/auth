/**
 * Calls the auth service from a browser or a native app. It has no dependencies.
 *
 * Passwords go from here straight to the service and not through the server of the app. The service blocks an
 * address after a few failed sign-ins, and behind a server all people share one address.
 */
export interface AuthConfig {
  /** The address of the service, AUTH_URL in the env file. */
  url: string;
  /** The project, AUTH_PROJECT_ID in the env file. */
  project: string;
}

export interface Member {
  id: string;
  email: string;
  displayName?: string | null;
  emailVerified?: boolean;
}

export interface Tokens {
  accessToken: string;
  refreshToken: string;
}

export type SignedIn = Tokens & { user: Member };

/** The service said no. The message is written for the person. */
export class AuthError extends Error {
  status: number;
  code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = 'AuthError';
    this.status = status;
    this.code = code;
  }
}

export function createAuthClient({ url, project }: AuthConfig) {
  const base = `${url.replace(/\/+$/, '')}/api/auth/${encodeURIComponent(project)}`;

  /** For any other route of the project. */
  async function call<T>(method: string, path: string, options: { body?: object; accessToken?: string } = {}): Promise<T> {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: {
        ...(options.body && { 'Content-Type': 'application/json' }),
        ...(options.accessToken && { Authorization: `Bearer ${options.accessToken}` }),
      },
      ...(options.body && { body: JSON.stringify(options.body) }),
    });
    const answer = await response.json().catch(() => null);
    if (!response.ok || !answer?.success) {
      throw new AuthError(answer?.error ?? 'The sign-in service did not answer. Try again.', response.status, answer?.code);
    }
    return answer.data as T;
  }

  return {
    call,
    /** Also signs in, and sends the email that confirms the address. */
    register: (email: string, password: string, displayName?: string) =>
      call<SignedIn>('POST', '/register', { body: { email, password, ...(displayName && { displayName }) } }),
    signIn: (email: string, password: string) => call<SignedIn>('POST', '/login', { body: { email, password } }),
    /** With the ID token that Google gave the app, for an app without a server. */
    signInWithGoogle: (idToken: string) => call<SignedIn>('POST', '/google', { body: { idToken } }),
    /** Answers the same whether or not there is an account. */
    forgotPassword: (email: string) => call<void>('POST', '/forgot-password', { body: { email } }),
    resetPassword: (token: string, newPassword: string) => call<void>('POST', '/reset-password', { body: { token, newPassword } }),
    confirmEmail: (token: string) => call<{ email: string }>('GET', `/confirm-email?token=${encodeURIComponent(token)}`),
    confirmEmailChange: (token: string) => call<{ email: string }>('GET', `/account/email/confirm?token=${encodeURIComponent(token)}`),
    me: (accessToken: string) => call<Member>('GET', '/me', { accessToken }),
    /** Both tokens are new. Keep both. */
    refresh: (refreshToken: string) => call<Tokens>('POST', '/refresh', { body: { refreshToken } }),
    signOut: (refreshToken: string) => call<void>('POST', '/logout', { body: { refreshToken } }),
  };
}

export type AuthClient = ReturnType<typeof createAuthClient>;

/** localStorage fits, and so does a small wrapper around the secure storage of a phone. */
export interface TokenStorage {
  getItem(key: string): string | null | Promise<string | null>;
  setItem(key: string, value: string): void | Promise<void>;
  removeItem(key: string): void | Promise<void>;
}

const KEY = 'auth_refresh';

/**
 * Keeps somebody signed in, for an app that has no server. With a server, use auth-server.ts: its cookies are out
 * of reach of the scripts on the page.
 */
export function createSession(client: AuthClient, storage: TokenStorage) {
  let access: string | null = null;
  let refreshing: Promise<string | null> | null = null;

  async function forget(): Promise<void> {
    access = null;
    await storage.removeItem(KEY);
  }

  async function start({ accessToken, refreshToken }: Tokens): Promise<void> {
    access = accessToken;
    await storage.setItem(KEY, refreshToken);
  }

  async function renew(): Promise<string | null> {
    const refreshToken = await storage.getItem(KEY);
    if (!refreshToken) return null;
    try {
      await start(await client.refresh(refreshToken));
      return access;
    } catch (error) {
      // Only a clear no ends the session. A moment without the network does not.
      if (!(error instanceof AuthError) || error.status !== 401) throw error;
      await forget();
      return null;
    }
  }

  /** A refresh token works once, so everybody who asks at the same time waits for the same answer. */
  function refresh(): Promise<string | null> {
    refreshing ??= renew().finally(() => { refreshing = null; });
    return refreshing;
  }

  const accessToken = async () => access ?? refresh();

  return {
    start,
    accessToken,
    /** Who is signed in, or null. */
    async user(): Promise<Member | null> {
      const token = await accessToken();
      if (!token) return null;
      try {
        return await client.me(token);
      } catch (error) {
        if (!(error instanceof AuthError) || error.status !== 401) throw error;
        const next = await refresh();
        return next ? client.me(next) : null;
      }
    },
    /** A request to the API of this app, with the access token. Do not use it for other sites. */
    async fetch(url: string, init: RequestInit = {}): Promise<Response> {
      const send = (token: string | null) => {
        const headers = new Headers(init.headers);
        if (token) headers.set('Authorization', `Bearer ${token}`);
        return fetch(url, { ...init, headers });
      };
      const response = await send(await accessToken());
      if (response.status !== 401) return response;
      const next = await refresh();
      return next ? send(next) : response;
    },
    async end(): Promise<void> {
      const refreshToken = await storage.getItem(KEY);
      await forget();
      if (refreshToken) await client.signOut(refreshToken);
    },
  };
}
