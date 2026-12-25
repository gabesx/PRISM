# PRISM

Pull-request insight for GitHub: a PR list (all / authored / assigned / review requests), PR detail, and GitHub Docs.
Built to sit behind a catalogue (reverse proxy) that authenticates people; the app has no login of its own.

## Run locally

```bash
cp .env.example .env        # fill DATABASE_URL, DIRECT_URL, SETTINGS_ENCRYPTION_KEY, PRISM_DEV_USER_EMAIL
npm ci
npm run db:migrate          # prisma migrate deploy (never reset a database holding data)
npm run dev                 # http://localhost:3000
```

## Identity

The catalogue must send the signed-in person's email (default header `x-forwarded-email`, name in `x-forwarded-user`;
override with `PRISM_USER_EMAIL_HEADER` / `PRISM_USER_NAME_HEADER`). Users are created on first sight. Outside production,
`PRISM_DEV_USER_EMAIL` / `PRISM_DEV_USER_NAME` stand in for the header. **The app must only be reachable through the
catalogue**, otherwise anyone can send the header. Every identified person can use PRISM, including its settings.

## Settings

`/settings` is the one settings page: set up the GitHub App (id, private key, webhook secret, OAuth client), link your own GitHub account,
then switch PRISM on, pick the GitHub account, enable sync and onboard repositories.

The GitHub App credentials are saved in the database from that page (the private key, webhook secret and client secret encrypted with
`SETTINGS_ENCRYPTION_KEY`, write-only: never shown again). The environment variables in `.env.example` are an optional fallback for deployments
that prefer them; a value saved in Settings wins.

## GitHub App setup

PRISM reads GitHub through one **read-only GitHub App**. Register it at GitHub > Settings > Developer settings > GitHub Apps > New GitHub App
(for a company, register it under the organisation). `<URL>` is the address PRISM is published at: `http://localhost:3002` locally
(`APP_PUBLIC_URL` must be the same value), your https origin in production.

| Field | Value |
|---|---|
| GitHub App name | anything unique, e.g. `PRISM (local)` |
| Homepage URL | `<URL>/` |
| Redirect URI (callback) | `<URL>/api/prism/docs/connect/callback`, exactly this. Add no second one |
| Allow wildcard matching | off |
| Expire user authorization tokens | **on** (PRISM refreshes them) |
| Request user authorization (OAuth) during installation | off |
| Enable Device Flow | off |
| Setup URL, Redirect on update | empty, off |
| Webhook > Active | on. GitHub must be able to reach the URL: see "Webhooks on localhost" below |
| Webhook URL | `<URL>/api/prism/webhooks/github` |
| Webhook secret | a long random value: `openssl rand -hex 32`. Enter the same value in PRISM (Settings, step 2 below) |
| Repository permissions | **Metadata: Read-only** (always on), **Pull requests: Read-only**, **Checks: Read-only**, **Commit statuses: Read-only**, **Contents: Read-only** |
| Organization, Account, Enterprise permissions | **none**. Any other permission, or any write level, makes the installation report "drift" and PRISM refuses it |
| Subscribe to events | Pull request, Pull request review, Pull request review comment, Pull request review thread, Issue comment, Check run, Check suite, Status. (Installation events arrive without subscribing. Leave Meta and Security advisory as they are: PRISM ignores them) |
| Where can this GitHub App be installed? | **Only on this account** is enough for the one account or organisation PRISM trusts. Choose "Any account" only if it must be installed on an organisation other than the owner |

Then:

1. **Create the App.** Note its **App ID** and, under "Private keys", generate and download a `.pem`. Under "Client secrets", generate a client secret and copy
   it now (GitHub shows it once). The page also shows the **Client ID**.
2. **Environment** (`.env`): only `SETTINGS_ENCRYPTION_KEY` (any passphrase of 16+ characters, it encrypts the saved secrets) and `APP_PUBLIC_URL=<URL>`.
   Restart `npm run dev` after changing `.env`. The App credentials do not go here; you enter them in Settings in step 4.
   Delete the downloaded `.pem` once it is saved in PRISM.
3. **Install the App** on the account or organisation (App page > Install App), on all repositories or the ones PRISM should read. If
   the owner of an organisation must approve it, they do that at GitHub.
4. **Open `/settings`** (type the address; there is no menu entry) and fill in, top to bottom:
   - "PRISM GitHub App": the **App ID**, the **private key** (paste the whole `.pem` file, BEGIN and END lines included), the **webhook secret** (any value
     of 16+ characters; the same one as in GitHub if the webhook is on), the **Client ID** and the **Client secret**, then Save. The key and the two secrets
     are stored encrypted and are never shown again (leave a field blank later to keep the saved value).
   - "PRISM Integration": tick **PRISM enabled**, enter the account the App is installed on under "GitHub account whose installation to trust", Save, then **Check now**.
     It should report **Healthy**. If it says "drift", the App holds a permission outside the list above.
   - Tick **Sync pull requests from GitHub** (read-only), then onboard the repositories PRISM may use under "Repositories".
5. Each person links their own GitHub account once to read GitHub Docs: click their name at the bottom of the sidebar, then **Link GitHub account**.

### Webhooks on localhost

GitHub cannot call `localhost`. Either leave **Webhook > Active** off while developing (PRISM still re-reads repositories and pull requests on its
hourly pass and on **Check now**; you only lose instant updates), or run a tunnel (`cloudflared tunnel --url http://localhost:3002`, ngrok, smee.io)
and use its address as the webhook URL (`<tunnel>/api/prism/webhooks/github`). Keep the callback and homepage on `http://localhost:3002`: the callback
is only followed by your own browser. A webhook secret must be saved either way, or health stays "not configured".

More detail (what each permission is used for, access rules, rollback): `docs/prism/github-docs.md`.

## Checks

```bash
npm run lint && npx tsc --noEmit && npm test
npm run test:db             # needs a throwaway Postgres in DATABASE_URL
```

Docker: `docker/Dockerfile.web` builds the standalone server; the app never runs migrations itself.
The container's health check asks `/api/healthz`, which answers `ok`, or `not ok` (503) when the server cannot reach its database. It needs no identity and says nothing more.
Further notes: `docs/prism/`.
