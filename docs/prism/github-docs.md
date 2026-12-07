# PRISM GitHub Docs

A read-only reader for the Markdown documents of the organisation's repositories, under **PRISM > GitHub Docs** (`/prism/docs`). Each person reads what **their own GitHub account** can read. PRISM never writes to GitHub.

## What it reuses, and what is new

| | |
|---|---|
| **Reused** | The PRISM GitHub App and its installation (`prism_installations`), the trusted organisation (`prism.github.account_login`), the `prism_access` capability and the PRISM on/off switch, the PRISM shell, nav and sidebar, the GitHub error classification (`classifyFailure`), `secretBox` encryption, the Markdown libraries and the safe-link rules. The existing callers (pull request sync, webhooks, health) are unchanged. |
| **New** | The App was only used with **installation tokens** (the App acting as itself). Docs needs the **user authorization flow** (the App acting for one person): `Connect GitHub`, per-person encrypted tokens (`prism_github_connections`), refresh, revoke. Nothing else in PRISM reads those tokens. |
| **Not reused** | The older `GITHUB_OAUTH_*` settings flow (a shared, `repo`-scoped token for the Delivery pipeline). PRISM code is forbidden from touching it (`boundaries.test.ts`) and Docs does not. |

## Decision to confirm: reuse this App, or create a Docs-only App

Reusing the PRISM App means a person's Docs token carries **the App's permissions intersected with their own**. Today that is `metadata: read`, plus `pull_requests/checks/statuses: read` if pull request sync (Phase B) is approved, plus the new `contents: read`. Docs only ever calls the endpoints listed below, but the token is technically a superset of "Metadata + Contents". If you want exactly Metadata + Contents on the token, register a **second, Docs-only App** (Metadata + Contents read) and enter that App's client ID/secret in Settings > GitHub; its installation then has to be recorded in `prism_installations` too (today Docs looks up the installation of the trusted organisation there), which is a small follow-up change. Until you decide, the code assumes one App.

Endpoints Docs calls, all `GET`, all with the person's own token: `/user`, `/user/installations/{id}/repositories`, `/repositories/{id}`, `/repositories/{id}/git/trees/{branch}?recursive=1`, `/repositories/{id}/contents/{path}`. Plus the OAuth token endpoint (`POST github.com/login/oauth/access_token`: exchange and refresh) and, on **Disconnect**, `DELETE /applications/{client_id}/token` to revoke PRISM's own user token. None reads or changes a repository, organisation or installation. `boundaries.test.ts` pins this exact list of request methods.

## GitHub settings

**Needs an organisation owner (or the App's manager) in the GitHub UI. PRISM cannot do these:**

1. **Repository permissions > Contents: Read-only** on the App (Metadata stays read-only). Saving this makes GitHub ask the **organisation owner to approve the new permission** on the existing installation; until they accept, Docs reads fail with "not found" (the page hints at this).
2. **Callback URL**: `<public URL>/api/prism/docs/connect/callback` (exactly what PRISM sends; it is built from `APP_PUBLIC_URL`, shown on Settings > GitHub, and never differs between the authorization request, the code exchange and that display).
3. **Expire user authorization tokens**: leave **on** (default). PRISM refreshes: access token about 8 hours, refresh token about 6 months. (If it is off, tokens never expire and are still revocable.)
4. **Client ID** and a **Client secret** (App settings > "Client secrets" > Generate). Enter both in **Settings > GitHub > "GitHub Docs (PRISM GitHub App)"** (see below); nothing goes in the environment.
5. Keep **Request user authorization (OAuth) during installation** off and **Enable Device Flow** off; neither is used.
6. The installation's repository selection decides which repositories can ever appear (an App on "Only select repositories" shows only those).
7. If the organisation enforces **SAML SSO**, each person needs an active SAML session when they connect; otherwise GitHub hides the organisation's repositories from their token.

**PRISM configures (no GitHub UI), all in one place: Settings > GitHub** (`/settings?tab=github`, needs the General settings permission):

- The group **"GitHub Docs (PRISM GitHub App)"** holds the **client ID** and **client secret**. They are saved through the ordinary settings API: the secret is encrypted at rest with `SETTINGS_ENCRYPTION_KEY`, masked on the page, and a blank field keeps the saved one; the audit log records only which keys changed. These are deliberately separate from the Delivery credentials on the same tab (the personal access token and the OAuth App, which feed pull request ingestion and which PRISM never touches).
- Above the sync tools, **GitHub Docs status** says **Ready to connect** only when: the client ID and secret are usable, the encryption key is available, a callback URL can be built, a trusted organisation is chosen with an active installation, and that installation holds Contents: read. Otherwise it lists each issue in words. **Linked accounts** (people who have connected) is shown separately; zero is normal. The credentials are proven by the first successful link.
- **Each person links their own GitHub account in My account > Integrations** (`/settings/account?tab=integrations`), which is the only place the link/unlink buttons live. GitHub Docs shows what that account can read and, when nothing is linked, points there. Administrators configure; everyone else only links. The switch **Let people link their own GitHub account** (Settings > GitHub, same group as the credentials) controls that tab and is **off by default**: off hides the tab, refuses new links and makes Docs say linking is switched off; people who already linked keep reading and can still disconnect.
- **Callback URL**: one builder (`buildCallbackUrl`) serves the status display, the authorization request and the code exchange. `APP_PUBLIC_URL` (the same deployment value Google sign-in uses) wins, so an internal proxy origin never leaks in; the request's own origin is used only when `APP_PUBLIC_URL` is unset; set but invalid is reported as a setup error, never silently replaced.
- The trusted organisation and the installation: Settings > PRISM Integration (existing). Who may open Docs: the existing `prism_access` capability. Repository grants do not apply: GitHub decides what each person reads.
- Health: an installation holding `contents: read` on top of Phase A/B stays **Healthy**; any other level of Contents, or any other extra permission, is still drift.

Earlier builds read the client ID/secret from the environment (`PRISM_GITHUB_APP_CLIENT_ID`, `PRISM_GITHUB_APP_CLIENT_SECRET`, `PRISM_GITHUB_APP_CALLBACK_URL`). Those values were never populated in production and are no longer read.

**Rollback.** The release before this change (88bc6a8) reads the credentials from those environment values, not from Settings. Rolling back to it therefore leaves GitHub Docs showing "not set up" until the three values are put back in `.env.production.local` (the client ID/secret from the App page; the callback URL is optional) and `web` is recreated. Rolling back further, to the release before GitHub Docs (e407c51 / image 659a11443fe3), removes the Docs pages; the extra table is harmless and the saved settings rows are ignored. Nothing is lost either way: people's linked GitHub accounts and the saved settings stay in the database.

Deployment checks: `APP_PUBLIC_URL` must be set to the published https origin (it already is for Google sign-in); `web` must reach `github.com:443` (the OAuth token endpoint) as well as `api.github.com:443`; people's browsers must reach `github.com` for the authorize step.

## How access is enforced

- Every request: session (401), `prism_access` (403), PRISM on (404), Docs set up (503), the person's own GitHub connection (401 `not_connected` / `reconnect`). Then GitHub is asked with **that person's token**. A repository, document or image GitHub will not show them, or one outside the organisation, is `404`. There is no shared token and no server-side cache of repository names, trees or content; every response is `Cache-Control: private, no-store`.
- Repositories are addressed by numeric GitHub id; an owner or name from the client never reaches a URL.
- **Markdown only, server-side**: the document endpoint refuses any other type with 415 before asking GitHub; only a regular file is read (a symlink, folder or submodule is 404); at most 1 MB.
- **Images**: `/api/prism/docs/image` serves a file only when the (authorised) document actually embeds it, so it cannot read arbitrary files. Image types only, at most 5 MB, `nosniff`, SVG sandboxed with a CSP. Images on other hosts are never loaded.
- Connect: PKCE + `state` in an httpOnly cookie bound to the PRISM user; the stable numeric GitHub user id is stored (never the email); one GitHub account per PRISM account. Tokens are AES-256-GCM encrypted. A refresh is single-flight; a refused refresh token marks the connection `needs_reconnect` and the page offers **Reconnect GitHub**; a network failure never disconnects anyone.

## Limits

Default branch only. Trees GitHub truncates (very large repositories) are shown with a warning and are never presented as complete. The repository list stops at 2,000 repositories per person and says so. Relative links work for `.md` files that are in the tree; links to other files, folders or outside the repository are plain text.

## Verification

Automated (in the repository): path/tab rules, link and image resolution, the GitHub read layer (pagination, organisation filter, empty and truncated trees), the user authorization flow, the stored connection against a real database (encryption, one GitHub account per PRISM account, refresh single-flight, revocation), the route authorization matrix, and a two-account scenario with revocation (`docs.access.test.ts`). A browser run against a **fake GitHub** (two accounts, private repositories, revocation, zoom, keyboard, deep links) was also done on a production build.

**Still needs the real organisation and two real GitHub accounts** (nothing can stand in for these): that GitHub really shows each account only its own repositories; that revoking one account's access (remove from the team, or revoke the App under their GitHub settings) denies their next request; that the Contents permission approval flow works on the real installation; SAML SSO behaviour if enabled; and the actual callback URL registered on the App.

Checklist for the real run: connect as account A and account B; compare `/prism/docs` repository pickers with each account's real access (a private repository only A can read must be absent for B, including by direct URL `/prism/docs/<id>`); outside-organisation repositories never appear; open a long document with tables, code, heading links, relative links and an image from a private repository, check scroll, zoom, reset and keyboard; revoke A at GitHub and reload: the page must offer Reconnect and the direct tree/document/image URLs must be denied.
