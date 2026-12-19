# Apps without a server

`auth-client.ts` does everything. `createSession` keeps somebody signed in and refreshes the access token.

## A page in the browser

```ts
import { createAuthClient, createSession } from './auth-client';

export const client = createAuthClient({
  url: import.meta.env.VITE_AUTH_URL,
  project: import.meta.env.VITE_AUTH_PROJECT_ID,
});
export const session = createSession(client, window.localStorage);

await session.start(await client.signIn(email, password));
const user = await session.user(); // null when nobody is signed in
await session.end();
```

Any script on the page can read `localStorage`. That is the price of having no server, so keep foreign scripts off the
page. When the app has a server after all, use it as in `references/server-apps.md`.

### Google in the browser

The redirect routes of the service need a cookie that a page on another domain cannot use. Let Google give the page an ID
token, and hand that to the service. The client id is the one of the Google provider of the project, from
`authctl providers list`. At Google, the address of the app has to be among the authorised JavaScript origins.

```html
<script src="https://accounts.google.com/gsi/client" async></script>
```

```ts
google.accounts.id.initialize({
  client_id: GOOGLE_CLIENT_ID,
  callback: async ({ credential }) => session.start(await client.signInWithGoogle(credential)),
});
google.accounts.id.renderButton(document.getElementById('google')!, { theme: 'outline' });
```

GitHub and Microsoft have no such token, so they need a small server. Tell the person before you build one.

## A native app

Keep the refresh token in the secure storage of the phone. With Expo:

```ts
import * as SecureStore from 'expo-secure-store';

export const session = createSession(client, {
  getItem: (key) => SecureStore.getItemAsync(key),
  setItem: (key, value) => SecureStore.setItemAsync(key, value),
  removeItem: (key) => SecureStore.deleteItemAsync(key),
});
```

- **Google:** use the native sign-in library with the client id of the project as the web client id. Send the ID token it
  returns with `client.signInWithGoogle(idToken)`.
- **Apple:** send the identity token and the raw nonce to `POST /apple` with
  `client.call('POST', '/apple', { body: { identityToken, nonce } })`. The service has to know the bundle id of the app.
  That is a setting of the service and needs a deploy, so tell the person.
- **Emails** link to pages of the site URL. Point it at a web page that handles the link, or at a universal link that opens
  the app.

## Calling the API of the app

`session.fetch('https://api.my.app/orders')` adds the access token, and gets a new one when the old one ended. Use it only
for the API of this app, because whoever gets the token can act as that person. The API checks it with `GET /me`.

<!-- markdownlint-configure-file {"MD013": {"line_length": 120, "tables": false, "code_blocks": false}} -->
