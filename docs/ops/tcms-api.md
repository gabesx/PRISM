# TCMS read-only API client

`src/lib/integrations/tcms/` is the one shared, server-side client for the te-tcms HTTP API. It replaces the direct-database
connection that was built first (removed; Performance has no connection to TCMS's MySQL). te-tcms stays the source of truth and is never
modified from here. Nothing in the app imports the client yet: no page, route or menu was added.

## Using it

```ts
import { tcmsApi } from "@/lib/integrations/tcms/client";

const r = await tcmsApi.testPlans({ status: "active" });
if (!r.ok) return fallback; // r.reason: disabled | misconfigured | unauthorized | forbidden | not_found | rate_limited | unavailable | timeout | redirected | too_large | bad_response | error
r.data.forEach((plan) => { /* ... */ });
```

- Never throws for a runtime problem, so a TCMS outage cannot break a page that handles `!r.ok`. After an outage or a timeout (15 s) or
  a rejected token (60 s) further calls are answered locally, then retried on their own. Connection failures and `429`/`502`/`503`/`504`
  are retried twice with backoff (a timeout is not retried: it already cost the whole wait), honouring a short `Retry-After`; a longer
  one is returned as `rate_limited` with `retryAfterSeconds`. A call that was queued, or is about to retry, checks the cool-down first.
- At most 3 requests are in flight at once (the rest queue): te-tcms serves from a 3-connection database pool and returns whole tables.
- The response must have the expected shape (`data` an array or an object as the endpoint documents, health `{status:"ok"}`), otherwise
  the result is `bad_response`, so a changed TCMS cannot hand a caller the wrong type.
- Server-side only. `clientBoundary.test.ts` fails if a `"use client"` file can reach `client.ts` or `config.ts`.
- Logs say `[tcms-api] <endpoint name> failed: <reason> (<status>)` and nothing else: never the token, a URL or query, or a body.
- Typed methods: `health`, `features`, `testPlans`, `testPlan`, `testPlanCases`, `testRuns`, `testRun`, `testCases`, `testCase`,
  `regressionRuns`. To add one, add it to `ENDPOINTS` in `client.ts` after reading the te-tcms handler (see "Endpoints").
- te-tcms lists return everything (test cases run to thousands of rows) **except `GET /api/test-runs`, which is server-paginated** (default 25 per page, `pageSize` 10|25|50|100, response `meta: {page, pageSize, total, totalPages}`; live: 166 runs, 7 pages of 25). A caller that wants every run must page; the first page is only the newest 25. Test run *detail* and the other lists are whole. The client caps a response at
  25 MB (`too_large`); callers should cache and filter rather than call per page view.

## Configuration

| Variable | Meaning |
|---|---|
| `TCMS_KEY` | A TCMS personal API token (`tcms_` + 48 hex). This is the name already in the operator's env file. |
| `TCMS_API_BASE_URL` | Where TCMS is served. For the portal: `https://te-portal.allofresh.com/tcms` (origin plus its `/tcms` prefix; the repo documents the portal in `docs/operations/tcms-quality-evidence-integration.md`). No existing variable held a URL, so this one is new. |
| `TCMS_API_TIMEOUT_MS` | Optional, 1,000 to 60,000, default 15,000. |

Both unset = integration off. One without the other = `misconfigured` (logged by variable name). The base URL must be https, without
credentials, query or fragment, on port 443, a real host name (no IP address, `localhost`, single-label, `.local` or `.internal` host)
and without dot, encoded or doubled path segments. Requests can only be built from the endpoint table with validated ids and
allowlisted query keys, and the final URL is re-checked against the configured origin and prefix. Redirects are never followed.
Certificate validation is the platform default and is never loosened (a test scans the module for overrides).

**Not passed to the `web` container.** `docker/docker-compose.yml` is unchanged on purpose: `.env.production.local` already holds
`TCMS_KEY`, and passing it through would put a token that can write to TCMS into the production container on the next deploy. Do that
only after the token question below is settled.

## What "read-only" means here, and what it does not

This client sends only `GET`, only to the endpoints below, to one origin. That restriction lives in Performance's code. It is **not**
a restriction on the credential:

- te-tcms tokens are **personal, user-level tokens** (`src/app/profile/tokens/actions.ts`). A token is `tcms_` + 48 hex, stored as a
  SHA-256 hash with an expiry and a revoke flag. It has **no scopes and no read-only mode**; it acts as its owner, with the owner's role
  (`admin`, `te`, `manager`, or `member` when the owner has none) from `src/lib/bot-auth.ts`.
- **Write routes need no role.** `POST /api/test-cases`, `POST /api/test-plans`, `POST /api/test-runs` and `PATCH /api/test-cases/{id}` have
  no role check, so any valid token, even a `member`'s, can create or edit test cases, plans and runs. `DELETE` and the settings routes
  need `te` or `admin`.
- **The token currently configured here very likely belongs to an `admin` or `te` user.** Checked with status-code-only GETs (bodies discarded):
  `GET /api/settings/integrations`, which origin/main restricts to those roles, answered 200. The running build is older than origin/main, so
  this is an inference from the repository, not a reading of the token's role (te-tcms has no endpoint that reports it). So this token can write, delete and, through
  `PUT /api/settings/integrations`, change TCMS's Jira, Confluence and AI endpoints and keys. `GET /api/settings/integrations` itself masks
  secrets (booleans `hasApiToken`, `hasApiKey`). Anyone who obtains the value has all of that. Treat it as an administrator credential.
- There is **no way to obtain a truly read-only token from te-tcms today.** The least-privileged personal token (a `member` user's) can still
  create and edit test cases, plans and runs. Options, which need a decision and are not done: (a) change te-tcms to give tokens a scope or a
  `viewer` role and add role checks to the three unguarded write routes (a te-tcms change); (b) have the TCMS portal's nginx allow only `GET`
  on the paths in the table for this token's source (a gateway rule outside this repo); (c) accept the risk with a dedicated `member`
  service user, a short expiry, rotation, and the token kept out of anything but the host that needs it.

## Endpoints

te-tcms exposes about 60 routes. These are the GETs the client can reach. Each handler's body was read (origin/main `9a6767e`) and
performs no write. The two marked live were also called against the real service.

| Key | Path | Query | Notes |
|---|---|---|---|
| `health` | `/api/health` | | No token needed. Reachability only. Live. |
| `features` | `/api/features` | | Tribe, squad and feature tree (cached server-side). Live: 3 tribes, 5 squads, 345 features. |
| `testPlans` | `/api/test-plans` | `featureId`, `status` | Live: 12 plans; `status=active` returns 6. |
| `testPlan`, `testPlanCases` | `/api/test-plans/{id}`, `.../cases` | | |
| `testRuns`, `testRun` | `/api/test-runs`, `/api/test-runs/{id}` | `status` | The detail returns every case with its status. |
| `testCases`, `testCase` | `/api/test-cases`, `/api/test-cases/{id}` | `featureId`, `featureIds`, `priority`, `isRegression`, `q` | Unpaginated; the detail adds steps. |
| `regressionRuns` | `/api/reports/regression-runs` | `appName`, `version`, `executor`, `platform` | Handler delegates to `lib/regression-report`, in which no write call was found. |

Deliberately not reachable: `users` and `users/search` (personal data), `settings/*`, `test-documents*` (document bodies), `mcp/*`,
`chat-api/*`, `confluence/*`, `openapi`, and every `POST`, `PUT`, `PATCH` and `DELETE`. The deployed portal is older than origin/main:
`/api/users` and `/api/settings/app` answer 404 there, so a route that exists in the repository may not exist in the running build
(`not_found`). Auth failures are `401 {"error":"Unauthorized"}`, permission failures `403 {"error":"Forbidden"}`, a missing record `404`,
a bad id `400`; the unhandled error path returns 502 with the message. te-tcms has no rate limiting, no API versioning and no
`Retry-After` of its own (the client handles the standard ones in case a gateway adds them).

## Connectivity (checked 2026-11-18)

- `te-portal.allofresh.com` resolves publicly. `GET /tcms/api/health` answered 200 over valid TLS, from this Mac and from a throwaway
  container on `performance_egress` (the `web` container's outbound network). Unauthenticated data routes answer 401, not a redirect.
- This works **because the Mac mini is connected to the OpenVPN profile "Stg TE"**: that profile pushes a route to the portal's address
  through the VPN interface, and Colima's NAT follows the Mac's routes. Whether the portal answers without the VPN is **not established**
  (an attempt to bypass the VPN from the Mac failed instantly and proves nothing). So the deployed containers can reach TCMS today only
  while the host's VPN session is up. When it drops, calls return `unavailable`, and the rest of Performance carries on.
- Nothing about firewall, VPN or Tailscale was changed.

## Per-user VPN and identity (a separate concern, not implemented)

The requirement that each Performance user reach TCMS-backed features through their own Stg TE VPN is kept apart from this client.
This client's token is **one shared, personal admin/`te` token**: to TCMS every request is that one person, and TCMS has no SSO
hand-off, no way to pass an end user's identity along, and no per-user permission model for tokens. So a successful call proves
nothing about the person using Performance, and the Mac mini's own VPN proves nothing about a visitor's. Verifying a visitor's VPN
needs a trusted boundary in front of Performance (see the investigation notes: the Funnel's view of a visitor's address is not yet
verified, IPv6 and tailnet traffic bypass the VPN, and VPN users share one exit address). Per-user TCMS access should combine
Performance's RBAC, a verified VPN path, and a server-side check, never this token alone.

## Review of the client (what was checked, what was fixed)

| Area | Result |
|---|---|
| Configuration | Both values optional together; partial or malformed is `misconfigured`, logged by variable name. The token never appears in `JSON.stringify`, spreads, `util.inspect`, results or logs (tested). |
| Authentication | `Authorization: Bearer` on every call except `health`; never in a URL; sent only to the configured origin. |
| GET-only allowlist | One method, ten fixed paths, ids must be positive integers, query keys per endpoint. No method parameter exists; a test enumerates every endpoint and asserts `GET` with no body. |
| SSRF and redirects | https only, no IP-literal or local-looking host, raw-text path check (the URL parser silently resolves `/%2e%2e/`, so the raw text is refused), final URL re-checked against origin and prefix. `redirect: "manual"`: any 3xx or opaque redirect is `redirected`, never followed, so the token cannot be forwarded elsewhere. Residual: an attacker who controls DNS for the configured host could point it elsewhere; the host is operator configuration, not request input. |
| Response handling | 25 MB cap (declared and streamed), JSON content type required, shape checked. Error bodies are never read. |
| Fixed during review | No back-off when `Retry-After` was absent (it parsed as 0). Timeouts were retried (tripled the wait). No concurrency limit. A retrying call did not re-check the cool-down. Rejected responses left their connection open. No check that `data` had the expected shape. Opaque redirects were treated as a generic error. All fixed and tested. |
| Not done, by design | No response cache (callers should cache; only test runs are paginated), no per-endpoint typing beyond the handlers, no live use of `testRuns`, `testCases` or `regressionRuns` (they return whole tables). |

## Deployment readiness: NOT ready, and nothing was changed

**Do not describe this integration as production-safe.** The token is a personal admin or `te` token that can write to TCMS (see above),
and no read-only credential exists. The code is ready; the credential and the route are not.

Currently safe by construction: `docker/docker-compose.yml` has an explicit `environment` list (no `env_file`), so `TCMS_KEY` in
`.env.production.local` is used only by Compose for substitution and reaches no container (checked: the rendered config and the running
`web` container contain no `TCMS` variable). Nothing in Performance imports the client, so a deploy of this branch changes no behaviour.

Minimum change to make it available to the backend, **for later and only with a least-privilege token**: add to the `web` service
`environment` in `docker/docker-compose.yml`

```yaml
      TCMS_API_BASE_URL: ${TCMS_API_BASE_URL:-}
      TCMS_KEY: ${TCMS_KEY:-}
```

and set both in `.env.production.local`. Not to `cron` (it needs neither).

- **Expected route:** `web` (network `egress`) -> Colima NAT -> the Mac mini's routing table -> OpenVPN "Stg TE" interface -> the portal's
  address (`te-portal.allofresh.com`, pushed as a route by the VPN profile). Verified from a throwaway container on `performance_egress`
  (health 200 over valid TLS). Whether the portal answers without the VPN is not established.
- **VPN dependency:** the host's single VPN session. If it drops, or the profile's credentials expire, every call returns
  `unavailable` (or `timeout`) and the rest of Performance carries on. All of the host's other outbound traffic also rides that VPN.
  Per-user VPN access is a separate task and is not provided by this.
- **Secrets:** the token lives only in `.env.production.local` (git-ignored, mode 600 recommended), never in the compose file, image,
  logs or a PR. Rotate on staff change and on any exposure; it is revoked in TCMS (Profile > Tokens). It must be a dedicated service
  user's token with a short expiry, not a person's admin token. The Cloud SQL admin credentials (`TCMS_HOST`, `TCMS_USERNAME`,
  `TCMS_PASSWORD`) in that file are no longer used by anything and should be rotated and removed.
- **Health check after enabling** (read-only; from the host):
  1. `docker exec performance-web-1 node -e "fetch(process.env.TCMS_API_BASE_URL+'/api/health').then(r=>console.log(r.status))"` expects `200`.
  2. Authenticated, status only: `docker exec performance-web-1 node -e "fetch(process.env.TCMS_API_BASE_URL+'/api/features',{headers:{Authorization:'Bearer '+process.env.TCMS_KEY},redirect:'manual'}).then(r=>console.log(r.status))"` expects `200` (`401` = token rejected, `403` = role, `3xx`/timeout = route or VPN). Never print the token or a body.
  3. `docker logs performance-web-1 | grep tcms-api` shows nothing but endpoint, reason and status lines.
- **Rollback:** remove the two variables from `.env.production.local` and recreate only `web` (`docker compose --env-file
  .env.production.local -f docker/docker-compose.yml up -d --force-recreate --no-deps web`). The integration returns to `disabled`; there is
  no schema, data or dependency change to undo. To remove the code: revert the PR (the client has no callers).

## For module authors: consuming TCMS data

```ts
import { tcmsApi } from "@/lib/integrations/tcms/client";
import type { TcmsTestPlan } from "@/lib/integrations/tcms/types";
```

| Method | Returns on success (`r.data`) |
|---|---|
| `tcmsApi.health()` | `{ status: "ok" }`: reachability only, no token sent |
| `tcmsApi.features()` | `TcmsFeatureTree`: `{ tribes, squads, features }` |
| `tcmsApi.testPlans({ featureId?, status? })` | `TcmsTestPlan[]` |
| `tcmsApi.testPlan(id)`, `testPlanCases(id)` | plan detail, `TcmsTestCase[]` |
| `tcmsApi.testRuns({ status? })`, `testRun(id)` | `TcmsTestRun[]`, `TcmsTestRunDetail` (with its cases) |
| `tcmsApi.testCases({ featureId?, featureIds?, priority?, isRegression?, q? })`, `testCase(id)` | `TcmsTestCase[]`, detail with steps |
| `tcmsApi.regressionRuns({ appName?, version?, executor?, platform? })` | `TcmsRegressionRun[]` (row shape not pinned) |

Conventions:
- Always branch on `r.ok`. On failure `r.reason` is one of the values listed under "Using it"; show a neutral "TCMS data unavailable"
  state, never an error page. `disabled` and `misconfigured` mean "not set up" and are not user-facing errors. `unauthorized`
  and `forbidden` mean an operator must fix the token, so surface them in Data Health rather than to end users. `not_found` can also mean
  "this TCMS build lacks the route" (the portal is older than te-tcms main).
- Call only from server code (route handlers, server components, scripts). Never pass the result's raw rows to a client component without
  choosing the fields: TCMS rows hold free text and names.
- **Authorization is the caller's job.** The client authenticates Performance to TCMS as one shared identity. Check Performance RBAC (and,
  once it exists, the per-user VPN check) before calling, and never let a request choose a path, a base URL or a query key.
- Limits: whole tables per call (test runs are paged), no TCMS-side caching headers. Cache in Performance (the data changes at human speed),
  fetch narrowly (`featureId`, `status`), and do not call per page view. At most 3 requests run at once.
- Types come from te-tcms's handlers, and only `features` and `testPlans` were confirmed against the live service. A field a handler
  returns may be null; dates are ISO strings; `isRegression` and `isAutomated` are 0/1 numbers.

## Tests

`npm test` runs `src/lib/integrations/tcms/config.test.ts` and `client.test.ts` (78 tests): configuration and secret redaction, the SSRF
guard, endpoint and parameter validation, every status class (200, 401, 403, 404, 429, 5xx), timeout (not retried), outage, cool-down and
recovery, the three-request concurrency cap, redirect and opaque-redirect refusal, oversized, malformed and wrongly shaped responses,
GET-only behaviour, no token in URLs, logs or results, connections released on rejected responses, no certificate-check overrides, and that
nothing else in the app imports the client. All use mocked responses; none touches TCMS. `clientBoundary.test.ts` keeps the client out of
browser bundles. The live checks (health, features, test plans, one plan's detail, and a wrong token) were run by hand with a
throwaway script that read the token from the git-ignored env file and printed only statuses and counts.

## Where the token is kept (Settings)

Settings → Data & Sources → **Test Case Management Integration** (`/settings/tcms`, administrators / `manage_settings`) keeps the TCMS
address, token and timeout in the settings table. The token is encrypted at rest with `SETTINGS_ENCRYPTION_KEY` (like the Jira token),
is write-only (the page and `GET /api/settings/tcms` report only that one is saved and its last four characters), and a save is
refused if the encryption key is missing. Each field is validated before anything is written (https-only public host, token shape,
timeout 1,000–60,000 ms) and the audit log records which fields changed, never values.

`resolveTcmsApiConfig()` (`src/lib/integrations/tcms/settings.ts`) uses a saved field first and falls back to `TCMS_KEY`,
`TCMS_API_BASE_URL` and `TCMS_API_TIMEOUT_MS` for any field left empty. Nothing calls the client yet, so saving a token does not make
Performance contact TCMS. The token-scope warning above still applies: use the least-privileged account available.


## Regression Report page (Quality > Regression Report, `/qa/regression-report`)

The first consumer of the client. A server component reads te-tcms's `GET /api/reports/regression-runs` through `loadRegressionReport()` (`src/lib/integrations/tcms/regression.ts`), using the connection saved in Settings (environment as fallback). It is view-only, stores nothing and adds no API route of its own. Filters (release, year, squad, platform) and paging are applied here on the full list, because te-tcms returns every release in one array.

- Token: give it the te-tcms scope **Regression Report: read** only (`regression-report:read`). A token without it gets 403, shown as "not allowed to read the regression report".
- The client only accepts an https public host name, so a te-tcms on `http://localhost` cannot be connected as is.
