# authctl for Claude Code

This plugin has one skill, `auth-service`. Ask Claude Code to "add login to this app" and it adds sign-in through your
auth service: email and password, Google, GitHub, Microsoft or Apple. It also manages projects, users and emails, and
finds out why a sign-in fails.

## Install

```bash
claude plugin marketplace add AssafMashiah/auth
claude plugin install authctl@assafmashiah-auth
```

## What you need

- The address of a running auth service, and an account on it.
- Node.js 24 or later.

## What it does on your computer

- It installs [`authctl`](https://www.npmjs.com/package/authctl) from npm when you do not have it.
- `authctl` opens your browser once, so that you can sign in and approve it. It keeps its token on your computer.
- `authctl` talks to the auth service whose address you give it.
- Claude Code changes files in the app that you ask it to add sign-in to.

If you ran `authctl skill add` before, you have the same skill already. Keep one of the two.
