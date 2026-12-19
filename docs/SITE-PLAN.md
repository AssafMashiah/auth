# Public site plan

Status: doing

Created 2026-12-18. The agent that implements it updates the status.

## Goal

A public page on GitHub Pages that shows this repository as your very own
Auth0-like service: what it does, how it looks, how an app connects, and how to
deploy one.

## Decisions

| Part | Choice | Why |
| --- | --- | --- |
| Place | `site/` in this repository | The page changes in the same pull request as the feature it describes |
| Tools | Plain HTML, CSS and one small script | No new dependency and nothing to keep up to date |
| Colours and backgrounds | After stripe.com: white, navy and indigo, with a gradient ribbon. Light only | Asked for |
| Logo | The dot of Sharp Thought, which the admin has too | Asked for |
| Type and layout | Our own, with the serif of the admin | Only the colours and backgrounds should follow Stripe |
| Pictures | The logo and the pictures of the admin are copied at build time | One copy of each in the repository |
| Requests | Only to its own address | A page about sign-in should not report its visitors to others |
| Deploy | A GitHub Actions workflow, on a push to `main` that touches the page | The Worker keeps its own deploy through Cloudflare |

## The page

1. The opening, on a moving ribbon that the page draws itself, with a demo. Sign
   in to one of three projects, and see that only that project accepts the token.
   The demo makes and checks real tokens in the browser. A test proves that the
   service accepts them.
2. What an app gets.
3. The admin, in pictures.
4. How to install `authctl` and the skill. It shows the clone, because `authctl`
   is not on npm. Change the first step when it is.
5. How to connect an app: the command line, an agent, or plain HTTP.
6. How to deploy your own.

`llms.txt` at the root of the site points agents to the documentation as plain
text. `llms-full.txt` is a copy of `docs/llms.md`, made by the build.

Auth0 is named as a reference only: like it, but run by you. There is no
comparison on the page.

Every claim on the page has code behind it. These stay off the page until they
exist: sign-in by magic link or one-time code (there are email templates, and no
route that uses them), and a second factor (there are columns, and no code).

## Steps

- [x] Tests in `test/site/`
- [x] `site/` and `npm run build:site`
- [x] `.github/workflows/site.yml`
- [ ] Switch on Pages for the repository, with GitHub Actions as the source.
  Do this before the merge, or the first deploy fails
- [ ] Merge to `main`, then open the page

## Follow-up questions

1. Which licence should the repository have? It has none today, so others may
   read the code but have no right to use it. The project it started from,
   `evilUrge/cloudflare-auth`, has none either, so its author has to agree first.
   The page calls nothing open source.
2. Should the page have its own domain, such as a subdomain of yours? It is
   planned for `https://assafmashiah.github.io/auth/`.
3. Is "Auth" the name to keep? It is hard to find in a search.
4. Should the page link to a live demo of the admin, with made-up data?

<!-- markdownlint-configure-file {"MD013": {"tables": false}} -->
