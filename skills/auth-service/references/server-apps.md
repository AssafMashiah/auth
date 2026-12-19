# Apps with a server

How it fits together:

1. The form calls the service from the browser with `auth-client.ts`, and gets two tokens.
2. The page posts the refresh token to `/auth/session` of the app. `auth-server.ts` exchanges it and sets cookies that
   scripts cannot read.
3. A provider starts and ends on the server: `/auth/google` sends the browser away, and `/auth/callback` takes it back.
   The service ties this to a cookie on its own domain, which a page on another domain cannot use. So do not call the
   `/oauth` routes from the browser.
4. `user(request)` says who is signed in. It refreshes when it has to and returns cookies to send back.

`createAuthServer` takes these options:

- `origin`: set it to the address of the app when a proxy sits in front, because the server may then see another one.
- `secure`: pass false in development only. Safari drops secure cookies on `http://localhost`.
- `signInPath` and `callbackPath`: `/sign-in` and `/auth/callback` unless you say otherwise.

## Next.js

Put both files in `lib/`. In an app with a `src` folder, `lib`, `app` and `proxy.ts` all go in there. The imports use the
alias `@/` of `create-next-app`. Without it in `tsconfig.json`, add `"paths": { "@/*": ["./*"] }` or write relative paths.

```ts
// lib/auth.ts
import { createAuthServer } from './auth-server';

export const auth = createAuthServer({
  url: process.env.NEXT_PUBLIC_AUTH_URL!,
  project: process.env.NEXT_PUBLIC_AUTH_PROJECT_ID!,
  secure: process.env.NODE_ENV === 'production',
});
```

```ts
// app/auth/[provider]/route.ts
import { auth } from '@/lib/auth';

export async function GET(request: Request, { params }: { params: Promise<{ provider: string }> }) {
  return auth.start(request, (await params).provider);
}
```

```ts
// app/auth/callback/route.ts
import { auth } from '@/lib/auth';

export const GET = (request: Request) => auth.callback(request);
```

```ts
// app/auth/session/route.ts
import { auth } from '@/lib/auth';

export const POST = (request: Request) => auth.session(request);
```

```ts
// app/auth/sign-out/route.ts
import { auth } from '@/lib/auth';

export const POST = (request: Request) => auth.signOut(request);
```

A Server Component cannot set cookies, so the refresh happens in front of the pages. The file is `proxy.ts` since Next.js
16. Before that it is `middleware.ts`, and the function is called `middleware`.

```ts
// proxy.ts
import { NextResponse, type NextRequest } from 'next/server';
import { auth } from '@/lib/auth';

export async function proxy(request: NextRequest) {
  const { setCookies, requestHeaders } = await auth.user(request);
  const response = NextResponse.next({ request: { headers: requestHeaders } });
  for (const cookie of setCookies) response.headers.append('Set-Cookie', cookie);
  return response;
}

export const config = { matcher: ['/((?!_next/|auth/|.*\\..*).*)'] };
```

Each page, action and route that needs a person checks for itself. The proxy only keeps the session fresh.

```tsx
// app/account/page.tsx
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { auth } from '@/lib/auth';

export default async function Account() {
  const { user } = await auth.user({ headers: await headers() });
  if (!user) redirect('/sign-in');
  return <p>{user.email}</p>;
}
```

The form is a client component:

```tsx
'use client';
import { AuthError, createAuthClient } from '@/lib/auth-client';

const client = createAuthClient({
  url: process.env.NEXT_PUBLIC_AUTH_URL!,
  project: process.env.NEXT_PUBLIC_AUTH_PROJECT_ID!,
});

async function signIn(email: string, password: string) {
  const { refreshToken } = await client.signIn(email, password); // throws AuthError with a message to show
  const kept = await fetch('/auth/session', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ refreshToken }),
  });
  if (!kept.ok) throw new AuthError('The sign-in did not finish. Try again.', kept.status);
  window.location.assign('/'); // a full load, so that every page sees the new cookies
}
```

Registering works the same with `client.register(email, password, name)`.

The buttons are links. Use `<a>` and not `<Link>`, which would load the route ahead of time:

```tsx
<a href="/auth/google?next=/account">Continue with Google</a>
```

Show a message on `/sign-in` for `?error=cancelled` and `?error=failed`. Sign out with
`await fetch('/auth/sign-out', { method: 'POST' })` and then load a page.

## Hono, Remix, SvelteKit and others

The four routes get the standard `Request` and return its `Response` as it is. In Hono:

```ts
app.get('/auth/callback', (c) => auth.callback(c.req.raw));
app.get('/auth/:provider', (c) => auth.start(c.req.raw, c.req.param('provider')));
app.post('/auth/session', (c) => auth.session(c.req.raw));
app.post('/auth/sign-out', (c) => auth.signOut(c.req.raw));

app.use('/account/*', async (c, next) => {
  const { user, setCookies } = await auth.user(c.req.raw);
  for (const cookie of setCookies) c.header('Set-Cookie', cookie, { append: true });
  if (!user) return c.redirect('/sign-in');
  c.set('user', user);
  await next();
});
```

Set `callback` before `:provider`, so that it wins. Express has requests of its own: build a `Request` from the method,
the full address, the headers and the body, and copy the status and headers of the answer back.

## An API that gets a token

When a native app or another origin calls the server, it sends `Authorization: Bearer ...` and no cookie. Ask
`GET /me` of the project with that header, and answer 401 when it says no.

<!-- markdownlint-configure-file {"MD013": {"line_length": 120, "tables": false, "code_blocks": false}} -->
