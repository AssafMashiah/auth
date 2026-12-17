# Google login for the admin manager

Admins can sign in to the admin manager with Google. Once that works, password
login can be switched off. This covers admins only. The people who sign in to
your apps are not affected.

## How it decides who gets in

- Only an admin that already exists and is enabled gets in. Signing in never
  creates one.
- The first Google sign-in matches the verified Google address to the address of
  the admin, and stores the id of that Google account. From then on the id
  decides, so a reassigned address gives nobody access.
- Changing the address of an admin removes the stored Google account. The next
  sign-in links the account that owns the new address.

## Set it up

1. In the [Google Cloud console](https://console.cloud.google.com/auth/clients),
   create an OAuth client of type "Web application" with these redirect URLs:

   ```text
   https://auth.buildingis.art/api/admin/google/callback
   https://auth-dev.buildingis.art/api/admin/google/callback
   ```

   This client exists since 2026-12-17. It is called "Auth manager", in the
   Google project `calisthenics-care`.

2. Put the client id in `ADMIN_GOOGLE_CLIENT_ID`, in `wrangler.toml` and in
   `wrangler.dev.toml`.
3. Store the client secret as a Worker secret. Wrangler asks for the value:

   ```bash
   wrangler secret put ADMIN_GOOGLE_CLIENT_SECRET
   ```

   ```bash
   wrangler secret put ADMIN_GOOGLE_CLIENT_SECRET --config wrangler.dev.toml
   ```

4. Make sure the address of your admin account is the address of your Google
   account. A super admin can change it under Admin Users.
5. Deploy with `npm run deploy`. It applies the migration before the new code
   goes live, and the code needs that order.

   Merging to `main` also deploys production, because Cloudflare builds this
   repository from GitHub. Apply a new migration to the production database
   before you merge the branch that adds it.

The Google button shows once both values are set.

## Switch passwords off

Production has passwords off since 2026-12-17. The dev Worker still has them on.

To switch them off somewhere else, wait until every admin you need has signed in
with Google there:

1. Find the apps that sign in to the admin API with a password, and name their
   admins in the Worker secret `ADMIN_PASSWORD_SERVICE_ACCOUNTS`, separated by
   commas. Do this first, or those apps stop working:

   ```bash
   wrangler secret put ADMIN_PASSWORD_SERVICE_ACCOUNTS
   ```

2. Set `ADMIN_PASSWORD_LOGIN = "off"` in `wrangler.toml`.
3. Deploy.

This closes password login and password changes, and hides the form. Stored
passwords stay in the database, so the switch can be turned back. Sessions and
API tokens that exist keep working.

### Service accounts

An app has no Google account to sign in with. An admin named in
`ADMIN_PASSWORD_SERVICE_ACCOUNTS` keeps its password login. A wrong password for
such an admin gets the same refusal as everybody else, so the answer does not
give the address away. Keep the addresses out of this repository, which is
public.

An API token for one project is the safer replacement. Once no app needs a
password, delete the secret and the exception is gone.

## If you cannot get in

Set `ADMIN_PASSWORD_LOGIN = "on"` and deploy. This needs access to the
Cloudflare account. It helps an admin that has a password. An admin that was
added without one can only use Google.

The login page shows one of these reasons:

| Message | Cause |
| --- | --- |
| Not set up on this service | The client id or the secret is missing |
| Took too long or another browser | More than ten minutes passed, or the cookie is gone |
| Google could not confirm | Wrong secret, or a redirect URL that does not match. See the Worker logs |
| Not an admin here | No enabled admin has that address, or it is linked to another Google account |

<!-- markdownlint-configure-file {"MD013": {"tables": false}} -->
