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

`/settings` is the one settings page: link your own GitHub account, set the GitHub Docs OAuth client, then switch PRISM on,
pick the GitHub account, enable sync and onboard repositories.

The GitHub App id, private key and webhook secret are environment variables (see `.env.example`).

## Checks

```bash
npm run lint && npx tsc --noEmit && npm test
npm run test:db             # needs a throwaway Postgres in DATABASE_URL
```

Docker: `docker/Dockerfile.web` builds the standalone server; the app never runs migrations itself.
Further notes: `docs/prism/`.
