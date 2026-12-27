# Tenants

A tenant is a customer of the service: a group of projects, and the admins who run them. Projects and admins without a
tenant belong to the service itself.

## Add a customer

1. Open **Tenants** in the admin and add one, with a limit on its projects.
2. Open **Admins**, add the person with the address of their Google account, and choose the tenant.
3. Send them the address of the service. They sign in at `/admin`, or run `authctl login --url https://auth.example.com`.

## What an admin of a tenant can do

- Everything on the projects of the tenant: users, providers, emails, web addresses, tokens and the audit log.
- Make and delete projects, up to the limit.
- A viewer of a tenant only reads.

They cannot see other projects, admins, tenants, the settings or the email providers. A project of somebody else answers
as if it were not there.

Switching a tenant off signs its admins out and stops their tokens. The apps of the tenant keep working: people can still
sign in to them. Switch off a project to stop that.

## What tenants still share

- **The sender of emails.** Every project sends from the address of the service.
- **Project names.** They are unique in the whole service, so a name can be taken by somebody else.
- **The database.** Each project has its own user table and token secret, in one D1 database.

## In the code

`holdToTenant` in `src/middleware/admin-auth.ts` holds every admin call to the tenant before it looks at the role. A route
that is new is closed to tenants until it is listed there. `test/e2e/tenants.test.ts` tries every admin route against
the project of another tenant.
