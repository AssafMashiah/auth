# Admin UI redesign

<!-- markdownlint-configure-file {"MD013": {"tables": false}} -->

Status: done

Created 2026-12-17. The agent that implements it updates the status.

## Goal

The admin UI is easy to use and looks like the studio of our other product.
It has no top bar, carries the clay dot icon and is called Auth.

## Design language

| Part | Rule |
| --- | --- |
| Colours | Live in `admin/src/tokens.css` only, with the same names in both themes |
| Accent | Aqua, for the current place and the one primary action of a view |
| Type | Serif for page titles and big numbers, system sans for the rest, mono for ids |
| Surfaces | Flat cards with a thin border and 12 px corners. Shadows only on dialogs and toasts |
| Contrast | Every text colour meets WCAG AA on every surface. A test checks it |

## Layout

- A side menu on the left and the page beside it. No top bar.
- **Projects** in the menu opens and closes. Under it are all the projects and
  a **New project** button. The menu remembers whether it was open.
- Opening the admin shows the first project.
- The foot of the menu holds the settings and the signed-in admin.
- On a phone the menu moves to the bottom of the screen. Projects opens the
  full menu from the side.
- Every project tab and settings tab has its own address, so it can be linked
  to and the back button works.

## Steps

1. Tokens, shared components and icon. Status: done
2. Side menu with the projects. Status: done
3. Every page restyled. Status: done
4. Screens checked in both themes and on a phone. Status: done
5. README and its images. Status: done

## Problems found and fixed on the way

Most of these come from screens that read names the API does not send. One
was in the API: creating a project dropped its URLs.

| Screen | What went wrong | Now |
| --- | --- | --- |
| Edit user | Opened with an empty name and "not verified", and saving stored that | Loads the user first and sends only what was edited |
| User list | Name, verified and created were always empty | Shows name, sign-in methods and last sign-in |
| Project overview | JWT expiry always showed 60 and never saved | Shows and saves the real value |
| Project overview | Site URL and redirect URLs could not be cleared | An empty field clears the value |
| Audit logs | Every event showed as failed, and the event filter found nothing | Shows the real result and offers the stored event types |
| Audit logs | Next page showed the same events again | Show more loads further back |
| Admins | The viewer role could not be chosen | All three roles are offered |
| New project | Site URL and redirect URLs were accepted and then lost | The API stores them |
| Every date | Read as local time, so it was off by the time zone | Read as UTC and shown in local time |
| Every page | Offered buttons that the role may not use | Shows what the role can do. The API still decides |

## Follow-up questions

1. Does the theme stay one setting for all admins, or does each admin choose
   their own?
2. Do you want the three template types that the UI leaves out (invite and the
   two follow-ups) to be editable here?
3. An admin can give a user a password of any length, where registration asks
   for a strong one. Should the same rule apply to admins?
