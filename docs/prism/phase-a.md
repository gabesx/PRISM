# PRISM Phase A: GitHub App foundation (read-only)

PRISM (Pull Request Integration & Review Management) is a module of this dashboard, not a separate service. Phase A is the foundation: a GitHub
App connection, repository discovery and onboarding, repository-scoped access grants, a durable webhook inbox and an integration health page.
**Phase A cannot write to GitHub and shows no pull request content.** Pull request views are Phase B; comments are Phase C.

## What is in Phase A

| Piece | Where |
|---|---|
| Capabilities, gate, repository scope | `src/lib/prism/access.ts`, `gate.ts`, `scope.ts` |
| GitHub App auth (JWT, installation token), read-only client | `src/lib/prism/github/` |
| Webhook verification and minimisation | `src/lib/prism/webhook.ts` |
| Durable inbox, leased processing | `src/lib/prism/inbox.ts`, `process.ts` |
| Installation / repository reconciliation, health | `src/lib/prism/installations.ts`, `health.ts` |
| Onboarding, grants, capabilities | `src/lib/prism/repositories.ts`, `grants.ts` |
| API | `src/app/api/prism/**` |
| PRISM layout and home | `src/app/(prism)/` |
| Settings > PRISM Integration | `src/app/(authenticated)/settings/prism/`, `src/components/prism/PrismSettings.tsx` |
| Migration | `prisma/migrations/20261216000000_prism_foundation/` |

## Authorization model

Two independent checks, both required, both evaluated from the database on every request:

1. **A global capability** (what you may do): `prism_access` (open PRISM), `prism_comment` (Phase C), `prism_manage` (administer the integration).
   They live in the user's extra permissions, like `delivery_configure`. The Admin role holds `prism_manage` by default; nobody holds the others
   by default. Administrators hand out `prism_access` / `prism_comment` in Settings > PRISM Integration > Access.
2. **A repository grant** (which repositories): an active row in `prism_repository_grants` (`viewer` or `commenter`) on a repository that is
   `onboarded`, in an installation that is `active`.

`prism_manage` is **not** a content permission. It never satisfies a repository check: an administrator who wants to read a repository grants
themselves a grant, and that is audited. `access_performance` is neither required nor sufficient: PRISM has its own layout (`src/app/(prism)/layout.tsx`)
that asks for `prism_access`, reuses the dashboard header, branding and session, and shows no performance menu.

Every API route goes through `prismGate()` (`gate.ts`): session (401), capability (403), feature switch (404), then, for a repository,
an active grant (404, so existence is not revealed). The client names repositories and people only by internal id; a GitHub owner or repository
name sent by a client is never used. A test (`prism.authorization.test.ts`) fails if a route is added without the gate or without a row in the
authorization matrix.

Repository lifecycle: `discovered` (seen, grants nothing) -> `onboarded` (an administrator chose it) -> `disabled`; `removed` when GitHub no longer
lists it. A repository that leaves and returns comes back as `discovered`: the earlier decision does not carry over.

## Webhooks and durability

`POST /api/prism/webhooks/github` (public at `proxy.ts`; GitHub has no session):

1. closed (404) while PRISM is off; 503 if no webhook secret is set;
2. body size cap (1 MB, 413);
3. HMAC-SHA256 over the **raw** body, constant time, current and (during rotation) previous secret; failures are rate limited per client (429), valid deliveries never are;
4. event allowlist: `ping`, `installation`, `installation_repositories`. Anything else is answered 200 `ignored` and not stored;
5. the payload is **minimised** to the installation (id, account login/type, repository selection) and how many repositories it named: no sender,
   emails, URLs, node ids, raw body, or even repository names (the handlers re-read the repository list from GitHub). It is written to
   `prism_webhook_deliveries` (unique `delivery_id`) together with the hash of the raw body;
6. only after that write commits is the request answered 202. If the write fails the answer is 503 and GitHub records a failed delivery.

Processing is a separate **leased** step (`inbox.ts`): a worker claims rows with one `UPDATE ... FOR UPDATE SKIP LOCKED`, holding a 5-minute lease.
A worker that dies leaves a lapsed lease and the next pass takes the delivery over; completion is conditional on the lease token, so a worker that
lost its lease writes nothing; after 5 attempts a delivery is `failed` and kept for a person to look at. Handlers are idempotent. Finished deliveries
are deleted after 30 days.

**Reconciliation does not depend on webhooks or on GitHub redelivery.** The hourly cron call, the "Check now" button and every installation webhook
ask GitHub for the installation list and each installation's repository list and make the database match (read-only). A missed or lost delivery is
repaired by the next reconciliation. A cut-off repository listing (page cap) never marks anything removed.

## Health

Settings > PRISM Integration > Connection shows one of Healthy, Degraded, Needs attention, Not configured, with the reasons: missing deployment
values, no installation, an inactive installation, a failed GitHub check (with a short code such as `forbidden` or `rate_limited`), a stale last
success, a stuck or failed inbox, and **permission drift**: the Phase A installation must hold exactly `metadata: read`, so any write permission
turns it red.

## GitHub App setup (done by a person in the GitHub UI)

Prerequisites: an owner of the GitHub organisation that owns the repositories (the App is registered under that organisation, not a personal account),
and the dashboard's public URL (`PERFORMANCE_PUBLIC_URL`).

1. **Generate the webhook secret** locally (at least 32 random bytes), for example `openssl rand -hex 32`. Put it in `.env.production.local` as
   `PRISM_GITHUB_WEBHOOK_SECRET`. Do not paste it anywhere else.
2. GitHub > the organisation > Settings > Developer settings > GitHub Apps > **New GitHub App**:
   - Name: for example `Allofresh PRISM` (unique across GitHub).
   - Homepage URL: the dashboard's public URL.
   - Callback URL: leave empty. **Request user authorization (OAuth) during installation**: off. Expire user authorization tokens: not applicable.
   - **Webhook**: Active; URL `<public URL>/api/prism/webhooks/github`; Secret: the value from step 1; SSL verification: enabled.
   - **Permissions** (Repository permissions): **Metadata: Read-only** and nothing else. No organisation or account permissions.
   - **Subscribe to events**: none to tick. GitHub delivers the `installation` and `installation_repositories` events to every App on its own (confirm on the App's Advanced page after saving).
   - Where can this GitHub App be installed: **Only on this account**.
3. After saving, note the **App ID**. Under "Private keys", **Generate a private key** (a `.pem` downloads). Encode it on one line and put it in
   `.env.production.local` as `PRISM_GITHUB_APP_PRIVATE_KEY_B64`:
   `base64 < downloaded-key.pem | tr -d '\n'`. Put the App ID in `PRISM_GITHUB_APP_ID`. Keep the `.pem` out of the repository and out of chat.
4. **Install the App** on the organisation, choosing **Only select repositories** and ticking just the repositories PRISM may use.
5. Redeploy `web` so it picks up the three environment values (`docker compose --env-file .env.production.local -f docker/docker-compose.yml up -d web`).
6. In the dashboard: Settings > PRISM Integration. Switch **PRISM enabled** on, enter the organisation's login as the trusted account, press **Check now**.
   The installation and its repositories appear as `discovered`.
7. **Onboard** the repositories PRISM may use, give people the **Open PRISM** capability, and **grant** them repositories.
8. Verify: the `ping` GitHub sends when the App is created, and the `installation` event from step 4, arrive before PRISM is switched on and are answered 404 (GitHub does
   not retry them): that is expected, and "Check now" in step 6 discovers the installation regardless. In GitHub > the App > Advanced > Recent deliveries press **Redeliver** on the
   `ping`: it must now be 2xx. The health page is Healthy; a person with a grant sees the repository at `/prism`, a person without one sees none.

GitHub Docs (`docs/prism/github-docs.md`) additionally needs **Contents: Read-only** and a callback URL on the same App. Health accepts `contents: read` on top of either set and still flags any other level of it.

Later phases ask for more permissions (Pull requests, Checks, Commit statuses: read in Phase B; Pull requests: write in Phase C). Each is a separate
change that the organisation's owner approves in GitHub, and the health check will show them as drift until the code for that phase expects them.

## Deployment notes

- New environment values: three secrets (above). No new network path: `web` already reaches `api.github.com`, and the Funnel's `/` handler already carries the webhook path.
- The migration is additive (four new tables, one User relation) and is applied like every other (`dc run --rm migrate`). It touches no existing table.
- PRISM is dark until `prism.enabled` is switched on: with it off the PRISM menu entries are hidden, the pages and APIs answer 404/notice, the webhook answers 404 and the cron/ticker do nothing.
- **PRISM-only accounts and mandatory account actions.** `/settings/account` (My account) lives in the performance shell, whose layout needs `access_performance`.
  A person without it who must change their password (`mustChangePassword`), or who holds a PRISM capability, is still let into that one page, in a minimal shell with
  no performance menu (`mayOpenAccountPageWithoutPerformance`, `(authenticated)/layout.tsx`). While a change is forced the proxy keeps every other page closed, as for everyone;
  afterwards sign-in lands them in PRISM (`shouldLandInPrism`) instead of on a 403. Every other page of the performance shell stays closed to them. SSO-only enforcement
  was not needed: password accounts without `access_performance` can complete the forced change.
- **Role page access.** The PRISM pages (`prism-home`, `prism-settings`) are part of Roles & Access. Built-in roles with no stored row may open them (the PRISM capability
  and a repository grant are still required); a custom role (such as Leads or Guest) starts with them denied until an administrator ticks them.
- **Delivery module.** Untouched. PRISM reuses only its read-only `GithubClient` (request budget, retry and rate-limit handling). It has no foreign key to `scm_repositories`
  or `delivery_*`, does not use the squad-based Delivery scope, and never reads the Delivery GitHub credentials.

## Not in Phase A

Pull request, diff, review and CI views and webhook events for them (Phase B); commenting and any GitHub write, `commenter` grants having no effect yet (Phase C);
cross-repository and revocation end-to-end hardening, rate-limit handling for writes and accessibility testing (Phase D).

## Unverified without a real installation

Everything above was tested against a fake GitHub (fixed request/response shapes taken from GitHub's documentation) and a throwaway database. These behaviours have
**not** been observed against GitHub, and each is checked in the first real run (Settings > PRISM Integration > Check now, then Recent deliveries):

1. The `installation` and `installation_repositories` events reach an App with no event ticked, and their payload fields are as used (`action` values `created`, `deleted`, `suspend`, `unsuspend`, `new_permissions_accepted`; `installation.id`, `account.login/type`, `repository_selection`).
2. `POST /app/installations/{id}/access_tokens` accepts a body of `{"permissions": {"metadata": "read"}}` and answers 201 with `token` and `expires_at`.
3. `GET /installation/repositories` works with that metadata-only token and lists private repositories with `private`, `archived`, `default_branch`, honouring `per_page=100&page=`.
4. `GET /app/installations` reports `account`, `suspended_at`, `repository_selection` and `permissions` per installation, and the permissions of a Phase A App are exactly `{"metadata": "read"}`. If GitHub adds
   another default permission the health check will show it as drift (a false alarm to adjust in `PHASE_A_EXPECTED_PERMISSIONS`).
5. GitHub accepts the RS256 App JWT (issued 60 s in the past, 9-minute expiry, `iss` = App ID) made from the PKCS#1 key it issues, and tolerates this host's clock.
6. The rate-limit classification: a 403 with `Retry-After` / `x-ratelimit-remaining: 0` and a 429 mean "later"; a plain 403 means "forbidden". Secondary-limit behaviour is as documented.
7. Webhook deliveries are `application/json` with `X-GitHub-Event`, `X-GitHub-Delivery` (a UUID) and `X-Hub-Signature-256` computed over the exact raw body, and arrive with those headers intact through the Tailscale Funnel.
8. The Funnel is reachable from GitHub for `POST /api/prism/webhooks/github` (public DNS, TLS, request-size limits) and its `X-Forwarded-For` is the source that `TRUSTED_PROXY_HOPS=1` expects (used only to rate limit failed signatures).
9. A suspended installation reports `suspended_at` and an uninstalled one answers 404 to the token request, as the code assumes.
10. Replay: a captured, correctly signed delivery can be sent again after its row has been pruned (30 days). It is processed again, which is harmless (handlers are idempotent and re-read GitHub) but it is not rejected; GitHub gives no signed timestamp to prevent it.
