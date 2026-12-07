# Auth, branding and legal settings: plan and operations notes

Status: phase 1 (foundation), phase 2 (settings navigation, plus its header and My account corrections), phase 3
(branding & appearance) and **phase 4a (server-side sessions, database-backed throttling, admin lockout guard) phase 4b (break-glass recovery, guard wiring) and phase 4c (Google OIDC protocol and provider verification, with Google still off)** are implemented on the local branch
`feat/auth-p1-foundation`, uncommitted; **phase 1 verification is not complete** (see "Open verification items").
Later phases are designed here and not built.
Nothing in phase 1 changes sign-in behaviour: password login stays on, Google is off and cannot be turned on, sessions
are unchanged, and no legal enforcement exists yet.

## Phases

1. Foundation: schema, config/public-config split, unified audit, tests. **Done.**
2. Settings navigation regrouping. **Done** (see below).
3. Branding: asset upload and serving (`/api/public/brand/[kind]`), live login preview. **Done** (see below).
4. Authentication: Google OIDC, identity linking, session policy, brute-force settings, `user_identities`, `user_sessions`.
5. Registration: invitations, access requests, approval, admin-issued recovery links. **Approval mode and the Registration requests screen: done** (see "Phase 5: registration with approval"). Invitation links and recovery links are not built.
6. Legal: policy management UI, acknowledgment enforcement.
7. Dynamic login page.
8. Security Audit view and the full regression sweep.

## Verification items from phase 1: status

1. **`signoff.db.test.ts`: now passes on real PostgreSQL 17** (it was inconclusive on PGlite, which is one session). Includes
   "never leaves a tick on changed content (40 races, both orders)".
2. **PostgreSQL 17: done locally** (17.11, isolated instance, see below): migration replay and drift pass for all migrations
   including 4a's; every database suite passes (10 files, 134 tests: legal triggers, acknowledgment uniqueness under
   concurrency, branding, config, activity, signoff, sessions, throttle, lockout guard, login, recovery). Not done: a production-like PostgreSQL 17
   with the production extensions and settings (the self-hosted Postgres in `docker/docker-compose.yml`); that stays a
   pre-deployment step, on a copy, never the live database.
3. **CI still does not run the database tests or the migration replay.** Open. They need a fresh PostgreSQL 17 service per run
   (the legal suite refuses a database that already holds published versions).
4. **`docker/deploy.sh` destructive-SQL guard**: extracted to `docker/lib/destructive-sql.sh`, normalises SQL so multiline and
   embedded statements are caught, regression tests in `scripts/ci/destructiveSql.test.ts` (including both auth migrations). It
   is still a tripwire: assembled dynamic SQL, data-overwriting `UPDATE`s and `DROP CONSTRAINT` are not recognised. The script
   has not been run end to end (`--dry-run` needs the Docker host). Open.
5. **Test-only `updateAuthConfig` parameter: removed.** The enforced step is a constant in `src/lib/config/authPhase.ts`
   (now 4.1); tests mock that module.

### Isolated PostgreSQL 17 for development and tests (no Docker, no Colima, no service)

Installed with `brew install postgresql@17` (Homebrew also creates an unused default data directory; it is never started or
touched). The test cluster lives in a scratch folder on its own port, loopback only, Unix sockets off, `fsync` off:

```
PGBIN=/opt/homebrew/opt/postgresql@17/bin; D=<scratch>/pg17
$PGBIN/initdb -D $D/data -U perftest --auth=trust -E UTF8
$PGBIN/pg_ctl -D $D/data -o "-p 55434 -c listen_addresses=127.0.0.1 -c unix_socket_directories= -c fsync=off" -l $D/server.log -w start
$PGBIN/createdb -h 127.0.0.1 -p 55434 -U perftest perf_dbtests          # fresh per run: the legal suite needs it
DIRECT_URL=postgresql://perftest@127.0.0.1:55434/perf_dbtests DATABASE_URL=$DIRECT_URL npx prisma migrate deploy
DATABASE_URL=$DIRECT_URL npm run test:db
REPLAY_DATABASE_URL=postgresql://perftest@127.0.0.1:55434/perf_replay bash scripts/ci/check-migrations.sh   # perf_replay: empty
$PGBIN/pg_ctl -D $D/data stop
```

The PGlite recipe below still works for a quick check, but it is one session: it cannot run concurrency tests.

## Phase 4a: sessions, throttling, lockout guard (with the security corrections made in 4b's review)

Nothing here changes who can sign in or switches Google on: defaults reproduce today's behaviour (no idle limit, 7-day lifetime,
5 attempts per email, 20 per IP, 15-minute window). The Google settings are not writable (see `authPhase.ts`: step 4.1 unlocks
only session and attempt limits, and no route writes them until the settings page in 4e).

- **Schema** (`20261106000000_auth_sessions_throttle`, additive): `user_sessions` and `auth_throttle`. The migration does NOT
  record the legacy cutoff (see below).
- **Sessions** (`lib/sessions.ts`, `lib/auth.ts`): the cookie's JWT carries `jti` = the session row's id. `getCurrentUser` checks,
  in parallel with the user lookup, that the row exists, is not revoked, is inside the absolute lifetime and (if set) not idle.
  `last_seen_at` is the activity clock, written at most once a minute by one conditional UPDATE. Limits are read live, so a change
  applies to existing sessions at their next request. All timestamps come from the application clock and are compared in UTC.
- **Fail closed.** If the session row, the user row or the session policy cannot be read, `getCurrentUser` throws
  `AuthInfrastructureError` (request refused; it is neither "authenticated" nor "signed out") and logs `[auth:infra]`. A valid
  signature alone never authorises. `createSession` writes the row first; if that fails no cookie is issued and sign-in answers
  503. A failed activity write is logged and the request proceeds (the session was verified; a lagging clock can only expire it
  early). Logout clears the browser's cookie even when the server cannot revoke, and answers 503 saying so.
- **Legacy cookies** (no `jti`): honoured until their own expiry (never extended), the transition cutoff, and the absolute
  lifetime counted from issue; no row is created (first access is not activity); no idle limit; `sessionVersion` and account
  checks still apply.
- **The cutoff** (`session.legacy_until`) is anchored to when the NEW BUILD first runs, not to the migration: recorded as that
  moment plus 7 days by one atomic `INSERT ... ON CONFLICT DO NOTHING`, at server start (`instrumentation.ts`) or, if that did
  not happen, at the first legacy cookie. Concurrent first callers cannot disagree; nothing ever moves it (restart, redeploy,
  rollback and roll-forward all find it in place). It can only shorten a cookie's life. **If it cannot be established or verified**
  (the database refuses the write or the read, or the stored value is malformed) **legacy cookies are DENIED**, never treated as
  "no cutoff": `[auth:infra] stage=legacy_cutoff` is logged, those users sign in again (and get a session with a row), and the next
  request tries again. A stored value is believed only if it is an ISO-8601 UTC string that round-trips exactly (`lib/isoTime.ts`:
  `Date.parse` would turn the number 12345 or the text "2026" into a date), and a value further away than the transition itself
  (7 days plus a day) is refused as corrupt.
- **Revocation:** logout revokes the row; a password change revokes the user's rows (and `sessionVersion` still moves); an admin
  password reset or deactivation revokes the target's rows; `revokeAllSessions()` exists for "sign out everyone" (no route yet).
  The hourly cron purges rows that can never be valid again, and old throttle counters.
- **Throttle** (`lib/authThrottle.ts`): one atomic INSERT ... ON CONFLICT statement per attempt; keys are SHA-256 hashes of
  `scope:subject` (no emails or IPs stored); limits from config with bounds that cannot be configured away; retention two hours.
  A successful sign-in clears that account's own counter (`clearThrottle`) and gives back its single attempt on the address's
  budget (`refundThrottle`, window-checked, one at a time); it never resets the address budget.
- **Account identifiers** are normalised in one place (`lib/accountId.ts`: trim, lower-case) for the lookup and the throttle key.
- **Client address** (`lib/clientIp.ts`): the hop-th entry from the right of `X-Forwarded-For`, `TRUSTED_PROXY_HOPS` (default 1);
  validated as an IP, IPv4-mapped IPv6 reduced to IPv4, IPv6 bucketed by /64; unresolvable = one shared "unidentified" budget
  plus a one-time warning. Never a client-written value.
- **Enumeration:** every failure to sign in (unknown address, wrong password, no password, deactivated, pending, rejected,
  deleted) gets the same 401 and body, and exactly one bcrypt comparison (a throwaway cost-10 hash when there is nothing real),
  so time does not give the reason. The reason is audited internally as `auth.login_failed` (an unknown address by a 12-character
  hash of what was typed, never the text, since people paste passwords into the email box).
- **Admin lockout guard** (`lib/adminAccess.ts`): refuses any change that would leave no admin with a working way in, evaluated
  in the changing transaction under `pg_advisory_xact_lock`. Wired into user management (demote, deactivate) and into
  configuration writes for the password-sign-in toggle (inert until that setting becomes writable in 4.4).

### Rollback across the session boundary

**Treat rolling back past server-side sessions as a controlled operational decision.** Older builds ignore `user_sessions` (the
migration is additive and they run fine), but then, until the roll-forward: per-session revocation is NOT enforced (a session
ended by logout, or revoked by an admin, stays usable until its cookie expires unless every `session_version` is bumped); the idle
timeout is NOT enforced; `sessionVersion` revocation, active/status checks and the cookie's own expiry still are. Procedure:
run `npx tsx scripts/performance/check-rollback-floor.ts` (read-only). Exit 1: accounts with no password hash exist, and the
older build cannot handle them (the nullable-password floor, unchanged). Exit 3: the session boundary has not been acknowledged;
the output lists what is being given up and the containing step (`UPDATE users SET session_version = session_version + 1;` makes
everyone sign in again). Re-run with `--accept-session-boundary` once someone has accepted it, and record who and why.

### Performance of `getCurrentUser()` (baseline from 4a, unchanged by 4b)

PostgreSQL 17 on loopback, sequential: lookup p50 0.20 ms before, 0.24 ms after (user and session read in parallel; 0.34 ms if
done in series). Saturated, 40 requests in flight: 11,200 to 9,200 lookups/s. **Connection pool:** the request pool in
production is 7 (10 minus 3 for sync jobs, `dbPool.ts`). Each request now takes up to two pool connections at once instead of
one, for well under a millisecond. Measured on 7 connections: with 7 requests in flight, 8,400 to 5,600 lookups/s (p50 0.56 to
0.79 ms); with 60 in flight, 12,200 to 9,700 lookups/s (p50 2.85 to 5.28 ms, which is queueing for a free connection). That is
thousands of times this tool's traffic, so nothing was optimised; if it ever matters the options are caching the session row
for a few seconds (weakens revocation) or one joined query. Not done: premature.

## Phase 4b: break-glass recovery and the remaining guard wiring

Scope (from `docs/auth-phase4-design.md`, step 4b, after 4a had already delivered the throttle, configurable limits and the guard
infrastructure): the host-only recovery command, the guard wired into configuration writes, and the two items the design assigns
to 4b (uniform failures with a dummy comparison; the address-budget fix). No Google, no OIDC, no linking.

- **`scripts/performance/reset-admin-password.ts`** (logic in `lib/adminRecovery.ts`): dry run by default, `--yes` to act. Sets a
  one-time temporary password (144 bits, printed once, never stored or logged), forces a change, bumps `sessionVersion`, ends the
  account's sessions, clears its sign-in failure counter, writes `auth.admin_recovery_cli` naming the OS user. Refuses a
  non-admin or a deactivated, pending, rejected or deleted account (recovery is not a way around account authorization),
  changes no role, scope or setting, enables no method, and the person still signs in through the normal credential check.
- **Guard in configuration writes:** `writeAuthConfigChanges` runs `assertAdminAccessPath` for `auth.password_enabled`, in the
  same transaction under the same lock; the refusal is a 422 and writes nothing. Inert until 4.4 makes the setting writable.

## Phase 4c: Google OIDC protocol and provider verification (Google stays OFF)

Scope, from `docs/auth-phase4-design.md` step 4c: the OIDC protocol, short-lived single-use flow state, provider configuration and
verification state. **Out of scope and not done:** linking identities, creating users, creating sessions through Google, roles or
scopes, enabling Google for anyone, registration, legal enforcement. `user_identities` is NOT created (4d). `auth.google_enabled`
and `auth.password_enabled` remain unwritable (`authPhase.ts` 4.1). A validated Google identity is an in-memory, frozen result
(`VerifiedGoogleIdentity`) that nothing stores and that grants nothing.

- **Library:** `openid-client` 6.8.8 (pinned exactly; published 2026-09-05; its `jose` dependency is satisfied by the project's).
  Builds and runs under Node 24 and this Next.js (production build verified). **The issuer is a constant**
  (`https://accounts.google.com`, `lib/oidc/googleConfig.ts`): not a setting, not an environment variable. The only test seam is
  `lib/oidc/discovery.ts`, which tests replace with a module mock that points at an isolated local provider.
- **Flow (`POST /api/auth/google/start`, `GET /api/auth/google/callback`):** in 4c, administrator only and `{"intent":"test"}`
  only (4d/4e added the other intents, below). Authorization code + PKCE (S256), `state` and `nonce`
  from the library's CSPRNG generators, `prompt=select_account`, scopes `openid email profile`. The redirect URI comes from
  `APP_PUBLIC_URL`, never from the request. Every library request is bounded to 8 seconds.
- **Flow state (`oidc_flows`, migration `20261107000000_oidc_flows`):** short-lived (10 minutes; the database refuses more than 15),
  single-use, bound to the browser. Stored: a hash of the state, a hash of a random "binder" held in an HttpOnly
  `oidc_flow` cookie (`SameSite=Lax`, scoped to `/api/auth/google`, 10 minutes), the nonce, the PKCE verifier ENCRYPTED, a
  fingerprint of the provider configuration, the administrator and session it belongs to, and a server-chosen destination.
  **Consumption is one atomic `UPDATE ... WHERE consumed_at IS NULL AND expires_at > now AND state_hash = .. AND binder_hash = ..
  RETURNING`, done BEFORE anything is sent to Google.** A wrong browser matches nothing and does not burn the real flow. A user can
  hold at most 5 open flows; the hourly cron purges the rest.
- **Checks on what comes back:** state, nonce, PKCE and the issuer/audience/expiry claims by openid-client; **the ID token's
  signature by us, with `jose`, against Google's published keys, RS256 only** (openid-client does not verify the signature of a token
  received straight from the token endpoint; a token with perfect claims and a forged signature is refused by our check, and a
  test proves it); then from the VERIFIED payload: `sub`, `email`, `email_verified === true` (the string "true" is not accepted),
  `azp` rules, `iat` not in the future and a lifetime of at most 24 hours (jose checks neither), and the hosted-domain policy: when
  domains are configured, the `hd` claim is REQUIRED and both `hd` and the email's domain must be in the list (no suffix or
  look-alike matching). Identity is the Google `sub`; never the email, never `hd`.
- **Failures** redirect to a clean URL with a reason code from a closed list (`flow_invalid`, `session_mismatch`, `config_changed`,
  `id_token_invalid`, `signature_invalid`, `email_unverified`, `hosted_domain_missing`, `domain_not_allowed`, ...). Nothing the
  provider said, no code, state, token or verifier goes into a URL, a log line or an audit row. Development request logging skips
  the callback path (`next.config.ts`); `next start` does not log request URLs.
- **Provider configuration and verification** (`lib/oidc/googleConfig.ts`, `GET/PUT /api/settings/auth/google`): states
  `unconfigured` / `configured` / `verified` / `stale` / `failed`. Verified means a real test sign-in succeeded under exactly this
  configuration: tied to a fingerprint of (issuer, client ID, redirect URI, secret hash, allowed domains). Saving a change to the
  client ID, secret or domains clears the verification in the SAME transaction and audits it; independently, any mismatch between
  the stored fingerprint and the current configuration (a changed `APP_PUBLIC_URL`, a hand-edited row) shows as stale.
  **Freshness policy: a verification lasts 30 days**, then it is stale until re-tested. Enabling Google (step 4d/4e) must require
  `state === "verified"`. The secret is encrypted at rest, write-only, and never returned.

### What real Google testing still needs (not done)

Everything above is verified against an isolated mock provider with real RSA keys, PKCE and redirect enforcement. **Real Google has
not been exercised.** A staging test, explicitly authorised, would: create a Google OAuth client (type "Web application") with the
redirect URI `<APP_PUBLIC_URL>/api/auth/google/callback`; set `APP_PUBLIC_URL` and `SETTINGS_ENCRYPTION_KEY`; save the client ID,
secret and a domain list; run the test sign-in with a Workspace account in an allowed domain (expect `verified`), with a consumer
Gmail account (expect `hosted_domain_missing`) and with a Workspace account in another domain (expect `domain_not_allowed`);
confirm the issuer in real ID tokens is exactly `https://accounts.google.com` (openid-client rejects the legacy short form
`accounts.google.com`; if Google ever sends it, that is the single place to relax); confirm no authorization code appears in the
server log.

## Phase 4d and 4e: Google sign-in, linking, and the Authentication & SSO page (Google stays OFF until an administrator enables it)

Scope: sign in with a linked Google account; first-time linking that needs the account's password; reauthentication; disconnecting;
the guards that stop an administrator lockout; the settings page. **Not done, on purpose:** registration, creating users or roles
through Google, legal enforcement, administrator-assisted linking for accounts with no password (all Phase 5), Microsoft. Nothing
turns Google on after a deploy: `auth.google_enabled` defaults to false and the migration writes nothing.

**Real Google has not been exercised.** Everything below is verified against the isolated mock provider (see "What real Google testing
still needs" under 4c, which still applies, plus the extra checks listed at the end of this section).

- **Schema (migration `20261108000000_identities_and_link_challenges`, additive).** `user_identities` (unique `(provider, subject)`
  and unique `(user_id, provider)`, so one Google account belongs to one user and a user has one Google account, enforced by the
  database and therefore race-proof; cascade on user delete) and `link_challenges` (hashed token, attempts, expiry the database
  caps at 15 minutes).
- **Identity is the Google `sub`.** Never the email (it can change or be recycled) and never `hd`. The email recorded at link time
  (`email_at_link`) is for display and for the allowed-domain check on administrators' access path.
- **Sign-in (`intent: "login"`, public).** Only while Google is *operational*: enabled, a verification on record that still matches
  the current configuration, and `AUTH_SSO_DISABLED` unset. The callback decides, by `sub`:
  - linked identity, account can sign in (active, not deleted, status active) -> session (`auth_method = google`), `auth.sso_login`;
  - linked identity, account disabled / pending / rejected / deleted -> refused;
  - no identity, an active account holds that address, has a password, and has no other Google link -> **link challenge** (below);
  - anything else (no account, account with no password, account already linked to a different Google account) -> refused.
  **No user is ever created and no role assigned.** Every refusal is the same `/login?error=sso`; the reason is in the audit row only.
- **First-time link needs the password.** The challenge stores only what Google asserted; the browser holds a random token in an
  HttpOnly cookie (only its SHA-256 is stored), valid 10 minutes, single use. `POST /api/auth/google/link-confirm` takes the account's
  password. Every try, right or wrong, is counted on the challenge in one atomic UPDATE (5 tries, then it is spent), counts against the
  same per-account and per-address budgets as the login form (successful link refunds its address attempt, clears the account's count,
  exactly as login does), and runs one bcrypt on every path. The identity insert, the challenge consumption and the audit row are one
  transaction; two simultaneous confirmations create one identity, and one Google account cannot be linked to two users.
- **Linking while signed in (`intent: "link"`)** needs a recent reauthentication; **`reauth`** is a fresh Google login
  (`prompt=login`, `max_age=0`, and the ID token must carry a current `auth_time`), accepted only for the SAME `sub` that is linked.
  Until Google is switched on for everyone, an administrator may connect their own account once the provider is verified (so the
  provider can be verified end to end by someone who will really be able to use it).
- **Recent reauthentication is server-side state.** `user_sessions.reauth_at`, written only after a password check (`POST
  /api/auth/reauth`, link-confirm) or a verified Google reauth; five-minute window, checked on the server on every sensitive action
  (link, unlink, first password). It is not in the cookie, the JWT or the request.
- **Disconnect (`POST /api/auth/identities/unlink`)** needs recent reauth and a password you can still use while password sign-in is
  on, and, for administrators, a remaining working administrator (`withAdminAccessGuard`, `removeIdentity`). An administrator can
  disconnect someone else (`POST /api/settings/users/identity`, `manage_users`, explicit `confirm`, audited) and that signs the user out
  everywhere; linking again needs the account's password.
- **First password for a Google-only account (`POST /api/auth/set-password`)** needs a linked Google account and a Google reauth within
  five minutes; it only sets a password while none exists (atomic), bumps `session_version` and revokes every other session.
- **Password sign-in switched off** (`auth.password_enabled = false`): the login route answers the ordinary "Invalid email or password"
  without doing password work; `AUTH_FORCE_PASSWORD_LOGIN=1` turns it back on and bypasses nothing else.
- **Kill switch `AUTH_SSO_DISABLED=1`:** Google start, callback and link-confirm answer 404 and the login page does not offer Google;
  password sign-in is untouched. It overrides the setting; remove it and restart `web` to restore.
- **Turning Google on** (`auth.google_enabled`, through `/api/settings/auth`, confirmed, audited) is refused unless: the provider
  state is `verified` (fresh, matching, not failed since); the administrator who verified it is still an active administrator;
  and that administrator has linked their own Google account. **Turning a method off, narrowing the allowed domains, or changing the
  provider** is refused (nothing written) when it would leave no administrator able to sign in, decided inside the changing
  transaction under the admin-access lock. Saving a change to the provider's client ID, secret or domains also switches Google
  **off** and clears the verification, so a re-verification can never quietly turn it back on. The client ID and the allowed domains
  cannot be written through the generic configuration (`viaProviderEndpoint`), only through the provider endpoint.
- **Authentication & SSO page (`/settings/auth`, `manage_settings`; `GET/PUT /api/settings/auth`).** Allow-listed keys only
  (`lib/config/authSettingsKeys.ts`): the two method switches, idle and absolute session lifetime, and the three lockout numbers.
  Provider panel (client ID, write-only secret, allowed-domain chips with a clear warning when empty, redirect URI, test sign-in,
  state badge), registration options shown disabled as "Not available yet", default role fixed to User, a live login preview built
  from the same `LoginForm`, Save / Discard, an unsaved-changes guard, and a confirmation dialog that states what a save will do.
  Environment overrides are shown as banners. There is no link to an audit page (none exists yet).
- **Cron** now also purges expired link challenges (`authPurged.linkChallenges`).
- **Rollback.** `check-rollback-floor.ts` additionally reports linked Google accounts (an older build ignores them: those people sign in
  with their password; accounts with no password already block the rollback) and a switched-off password method (an older build offers
  it again). Nothing is deleted by rolling back; linked accounts work again when you roll forward.

### Tests for 4d/4e

- Unit (no database): `adminAccess.test.ts` (Google as a way in, domain narrowing, identity removal), `authConfig.test.ts`,
  `googleConfig.test.ts`, `authSettingsForm.test.ts`, `proxy.test.ts` (exactly three new public routes), `nav.test.ts`,
  `rollbackAssessment.test.ts`, `protocol.test.ts` (`auth_time` / `max_age`).
- PostgreSQL 17 (`signin.db.test.ts` with the mock provider): enable preconditions; provider change switches Google off; kill switch;
  linked sign-in, subject-not-email matching, refusal matrix (deactivated, pending, rejected, deleted, no account, no password, other
  identity, wrong domain); link challenge (right password, five tries then spent, shared throttle, expiry, malformed, concurrent
  confirmations, one Google account for two users, password method off, purge); signed-in link (reauth required, stale reauth does
  not count, session binding, conflict); Google reauth (fresh login forced, only the linked account, stale `auth_time`); unlink and
  administrator guards; password-off login and the break-glass override; first password; settings API (allow-list, confirmation,
  lockout refusal); no secret in audit rows, logs or public config.

### Still not verified for 4d/4e

Real Google (staging, explicitly authorised); that Google honours `prompt=login` + `max_age=0` and returns `auth_time` (the code
refuses a reauth whose token does not prove a fresh authentication, so the failure mode is "reauth does not work", not "unsafe");
behaviour with Workspace policies that skip the account chooser; browser verification of the Google button and of the link page
with a live challenge (the pages render and the sign-in error and settings pages were checked in a browser; the Google button state
is covered by markup tests only). The foundation items still open: CI wiring of the DB tests and migration replay, an end-to-end run
of `docker/deploy.sh`, and testing on a restored production-like PostgreSQL 17 copy.

## Phase 2: settings navigation

Settings pages are shown grouped, with a breadcrumb, by `SettingsNav` (replaces the flat `SettingsTabs`):

| Section | Pages (label, URL) |
|---|---|
| Application | General `/settings` |
| Security & Access | User Management `/settings/users`, Activity log / My activity `/settings/activity`, My account `/settings/account` |
| Workspace | Team Roster `/settings/squad`, Workload Configuration `/settings/workload-analysis`, On leave `/settings/squad?tab=leave` (managers) |

Legal & Compliance, Authentication & SSO, Branding & Appearance and the audit view join these sections when their
pages exist; until then nothing links to them. `buildNav` still returns the flat, role-filtered list (the header links to
its first item), and `groupSettingsItems` groups it for display, so roles and hidden features apply unchanged.
Labels were aligned across the menu, breadcrumb, page heading and feature toggle (General, User Management, Team Roster,
Workload Configuration); a test reads each page's `<h1>` to keep them in step. All URLs are unchanged; no redirect was
needed.

## Phase 2 corrections

- **Header:** below 1024px the Engineering/QA/Settings menus collapse into one Menu button (a disclosure panel listing every
  destination); at 1024px and up the desktop dropdowns are unchanged. Checked at 320, 375, 390, 768, 1024 and 1280px for
  admin, manager, supervisor and a `user` with dashboard access: no horizontal scroll. One page-level cause outside the header
  (the admin dashboard's health chips could not wrap) was fixed with `flex-wrap`.
- **My account** moved from Settings to a profile menu in the header (My performance, My account, Sign out), available to
  everyone. Same route (`/settings/account`); it has its own breadcrumb (Profile > My account) and is no longer in the Settings
  navigation or highlighted under Settings.
- **On leave** stays under Workspace.

## Phase 3: branding & appearance

**Settings → Application → Branding & Appearance** (`/settings/branding`, admin only; server-side `manage_settings`).

| Field | Key | Default (today's look) | Limit |
|---|---|---|---|
| Application name | `branding.app_name` | Performance Dashboard | 1-60 chars |
| Subtitle | `branding.subtitle` | Sign in to continue | up to 100, may be empty |
| Organization name | `branding.org_name` | (empty; hidden) | up to 80 |
| Login footer | `branding.login_footer` | Allofresh · Performance Module | up to 160, may be empty |
| Primary colour | `branding.primary_color` | #059669 | #rrggbb, at least 3:1 contrast with white |
| Login background colour | `branding.login_background_color` | #f1f5f9 | #rrggbb |
| Login page theme | `branding.theme` | light | light / dark / system (login page only) |
| Logo (light / dark), Favicon, Login background image | `brand_assets` rows | none | see below |

- **Nothing is renamed without saved branding.** The tab title ("Apollo - Performance Dashboard"), header ("Performance
  Dashboard", "P" tile) and login page keep their built-in text until an admin saves a value. `readSavedAuthConfig` tells
  "saved" from "default".
- **Where it shows:** login page (all fields), header (saved name and light logo), tab title and favicon (saved name, favicon).
- **Save is one request** (`POST /api/settings/branding`, multipart): settings, uploads and removals commit in one transaction
  with their audit rows (`branding.changed`, before/after metadata only: hashes, types and sizes, never bytes). Any invalid
  value or file saves nothing.
- **Images** are raster only (PNG, JPEG, WebP; favicon PNG or ICO). Checked from the bytes: size, declared type must equal the
  file's own signature, dimensions, structure (PNG chunk checksums and no trailing data; JPEG end marker; WebP RIFF length; ICO
  entry bounds), no animation, pixel budget of 16 MP. Limits: logos 512 KB and 16-2048 px; favicon 128 KB, square, 16-512 px;
  background 1 MB and 320-4096 px. Metadata inside an image is not stripped (no re-encode).
- **Serving** (`GET /api/public/brand/[kind]`, public, four fixed kinds only): stored type only, `X-Content-Type-Options:
  nosniff`, CSP `default-src 'none'; sandbox`, `Cross-Origin-Resource-Policy: same-origin`, ETag, one-year immutable cache when
  the URL carries the content hash (`?v=`), otherwise revalidation, rate limited per IP. `next.config.ts` gives this path its own
  header rule so the global CSP cannot replace the sandbox CSP.
- **Preview** is the real login component (`LoginForm` in `preview` mode), fed the unsaved draft, inert and out of the tab
  order. Unsaved changes are protected by `useUnsavedChanges` (tab close/reload via the browser prompt, link clicks via a
  confirmation); browser back/forward cannot be intercepted.

## Phase 3 corrections

- **Images are re-encoded** (`src/lib/branding/normalize.ts`, `sharp`, now an explicit dependency). After the structural
  checks, each upload is decoded and written back out in the same format from its pixels alone, so EXIF/GPS/author, XMP,
  IPTC, PNG text chunks, ICC profiles and trailing bytes are not in what is stored or served. EXIF orientation is applied to
  the pixels first; colours are converted to sRGB; the decoder gets the 16 MP budget and fails on any error; the result is
  re-validated against the kind's size and dimension limits. ICO is rebuilt frame by frame as clean PNG frames (an icon with
  legacy bitmap frames is refused with a message). JPEG and WebP re-encode at quality 90 (lossy). Stored hash and size
  describe the re-encoded bytes.
- **Favicon:** pages carry exactly one icon link: the saved favicon, else `/default-favicon.ico` (`public/`). The built-in
  `app/favicon.ico` file convention was removed because it added a second link beside the configured one. `/favicon.ico`
  (route handler) redirects to the same icon for clients that ask for it implicitly. Verified in Chromium through the DevTools
  network log: with a saved favicon the browser requested only that icon.
- **Unsaved changes** (`useUnsavedChanges`): Back, link clicks (page and header) and reload are covered. A Stay / Discard
  changes dialog replaces `confirm()` (focus on Stay, Escape = Stay, focus trapped and restored). Back is caught with a
  one-entry history sentinel that is re-pushed while the dialog is open, removed after a save or discard, and stepped over on
  a confirmed leave, so no dead duplicate entry is left. Not covered: a multi-step jump from the browser's history menu
  (goes straight to the app), and code that calls `router.push` itself. Reload keeps the browser's own prompt.
- **Contrast:** the label on the brand colour is chosen for WCAG AA (4.5:1): white, else near-black slate, else black; any
  colour has one that passes, so the configured colour is never altered. Focus rings and footer text are chosen against the
  surface they sit on, per mode. No colour is rejected for being light. **Built-in brand colour changed to #047857**
  (emerald-700): white on the old #059669 was only 3.8:1. Reverting is one constant (`DEFAULT_PRIMARY`), at the cost of a dark
  label on the default button.
- **Dark logo:** with no dark logo, the dark login theme shows the light logo on a white plate. The branding page says so when
  the theme is dark or system and no dark logo is set.

## What phase 1 added

| Area | Where |
|---|---|
| `users.password_hash` nullable, `users.status` (`active`/`pending`/`rejected`) | migration `20261105000000_auth_foundation` |
| `audit_logs` gains `category`, `resource_type`, `resource_id`, `before_state`, `after_state` | same |
| `legal_documents`, `legal_document_versions`, `policy_acknowledgments` + triggers | same |
| `brand_assets` (raster only, 1 MB cap in the database) | same |
| Redaction (`src/lib/audit/redact.ts`), security events (`src/lib/audit/security.ts`) | |
| Config registry, validators, public allow-list, audited transactional writer (`src/lib/config/authConfig.ts`) | |
| `GET /api/public/login-config` (unauthenticated, rate limited) | |
| Effective legal version lookup (`src/lib/legal/effective.ts`) | |

Not created yet, on purpose (each belongs to the phase that uses it): `user_identities`, `user_sessions`, `invitations`,
`access_requests`, `password_recovery_tokens`, `link_challenges`.

## Decisions that shape later phases

**One audit trail.** Security events are rows in `audit_logs` with `category = 'security'`. Rows written before this
change keep `category = 'general'` and are never rewritten; the security view selects `category = 'security'` plus the
legacy `auth.*` and `users.*` actions (`securityEventWhere`). Redaction runs on write and again on read. Page-visit
analytics stay in `user_activity` and are never selected by the security view.

**Config is separate from `SETTING_DEFAULTS`.** The generic `/api/settings/config` endpoint reads and writes only keys
listed in `SETTING_DEFAULTS`, so keeping the auth keys out of it makes them unreachable through it (a test asserts this).
They are written only by `updateAuthConfig`: validated, audited in the same transaction, and rejected (not ignored) when
unknown, internal-only, or not yet enforced by a shipped phase. Sensitive keys need `confirmed: true`. The public login
config is built field by field; a new setting is private until someone adds it there.

**Nullable `password_hash`.** Readers audited: `login`, `change-password`, `users` route (writes only),
`flag-seeded-passwords` script, `seed`. All are null-safe. `verifyPassword` returns false for a missing hash. Rollback
floor: a build older than this migration throws for an account with a NULL hash. Nothing creates one until phase 4, and
`npm run perf:check-rollback-floor` (read-only) reports whether rolling back past the foundation build is still safe.

**Legal triggers (validated in `legalPolicy.db.test.ts`).**
- Versions are created as drafts only; a draft may be edited and discarded, never renumbered.
- Publishing is the only way in. The database stamps `published_at`, computes `content_sha256` from title and body, and
  requires `effective_at` and `published_by`. A future `effective_at` is allowed; a past one is not (1 minute of clock
  slack), so a version cannot be back-dated. It must be later than every other published version's, so "in force" is
  never ambiguous.
- A published version cannot be edited, un-published or deleted, by the client or raw SQL.
- Exception: a published version whose `effective_at` is still in the future can be withdrawn, with all content columns
  unchanged. A version that has taken effect can never be withdrawn; it is superseded. This avoids the trap of a
  mistaken future-dated version that could otherwise never be retracted.
- Acknowledgments are append-only (no update, no delete), only against a published version, unique per user, version and
  kind. `terms_acceptance`, `privacy_notice_viewed` and `optional_consent:<key>` are separate rows. A user who holds one
  cannot be hard-deleted.
- The proxy defaults to the Node.js runtime in this Next.js version, so phase 6 can enforce acknowledgment in the proxy
  against the database. The layout plus an API guard remains the fallback.

## Designs for later phases (for review at each boundary)

**Legacy sessions (phase 4).** Tokens without a `jti` are accepted only during a bounded transition: until their own
`exp` (at most 7 days from issue) and not past `session.legacy_until`, a cutoff set at the phase-4 deploy to 7 days
later. Original expiry is preserved. No `user_sessions` row is created for them, so first access after deploy is not
treated as activity; the idle timeout does not apply to them; the absolute lifetime is measured from their `iat`.
`sessionVersion` revocation still applies. After the cutoff they are rejected. Tests cover expired, revoked and
past-cutoff legacy tokens.

**Identity linking (phase 4).** One Google identity per user, keyed on `(provider, subject)` with a unique index. An
email match alone never links. First-time linking requires proof of the existing account: either a signed-in session
with a recent reauthentication (password entered within the last 5 minutes), or the password of that account on the link
challenge. Unlinking also needs recent reauthentication, and is refused if it would remove the last usable method.
Concurrent links are serialized by the unique index. User id, role, permissions, scopes and history are untouched.

**Recovery links (phase 5).** Issued only by an admin (`manage_users`) who has reauthenticated within the last 5 minutes.
Raw token shown once, only its hash stored, 1-hour expiry, atomically consumed. Issuance and use are audited without the
token. Recovering an admin account additionally requires that the issuer is a different admin, or, for a sole admin, the
host-side break-glass below. The "forgot password" form answers identically whether or not the account exists.

**Invitations (phase 5).** 72-hour expiry, single use, atomic consume, role and scopes chosen by the approving admin.

## Operations

### `AUTH_FORCE_PASSWORD_LOGIN=1` (emergency override, takes effect in phase 4)

Makes email/password sign-in available even if the stored setting turned it off. It does nothing else: the credential
check, account status, RBAC, rate limits and session validation all still apply, and it does not enable or verify any
other method.

- Activate: set `AUTH_FORCE_PASSWORD_LOGIN=1` in the web container's environment and restart `web` only.
- It is visible: the Authentication settings page shows a banner while it is active, and the public login config reports
  the password method as on.
- Remove: unset it and restart `web`. Then fix the stored setting from the settings page; the change is audited.
- Only the literal `1` counts.

### Running the database tests without Docker

`npm run test:db` needs a throwaway PostgreSQL, and the legal tests need it **fresh** (published versions cannot be
deleted). Never point it at a real database; the tests refuse any host but `localhost`, `127.0.0.1` or `postgres`.
Phase 1 was verified on an in-memory PGlite socket server (no Docker, no Colima):

```
# scratch directory, not the repo
npm i @electric-sql/pglite @electric-sql/pglite-socket
npx pglite-server --port=55433 --max-connections=4

export DIRECT_URL=postgresql://postgres:postgres@127.0.0.1:55433/postgres
REPLAY_DATABASE_URL=$DIRECT_URL bash scripts/ci/check-migrations.sh      # replay + drift
DATABASE_URL="$DIRECT_URL?pgbouncer=true&connection_limit=1" npm run test:db
```

PGlite is one session, so `pgbouncer=true` (no prepared statements) and `connection_limit=1` are required, and tests
that need real parallel connections (`signoff.db.test.ts`) cannot be meaningfully run on it; use a real Postgres for those.


## Phase 5: registration with approval

`registration.mode` (Settings, Authentication & SSO, Registration) is now writable: `disabled` (default), `invitation` (unchanged: an administrator
creates each account) or `approval`. Production stays `disabled` until an administrator turns it on.

**Flow (approval).** A person signs in with Google. The ID token is verified exactly as before (signature, issuer, audience, expiry, nonce,
`email_verified`, hosted-domain claim). With no linked identity and no account at that address, `lib/registration.ts` checks the domain policy for
a NEW account: the allow-list must be non-empty and **both** the address's domain and the signed `hd` claim must equal a listed domain (an exact
match, never a suffix). Then, in one transaction, it creates the account (`status = pending`, role `user`, no password), links the Google identity
and writes one `registration_requests` row. The person sees "Your access request is awaiting approval" on `/login`; no session is issued.

**States.** The account is the `users` row, so there is no second account system: `pending` -> `active` (approved) or `rejected`.
`getCurrentUser` refuses any session for a status other than `active`, so a pending or rejected account reaches no protected page or API even
with a validly signed cookie. They are listed under Registration requests, not in User Management.

**Deciding.** Settings, User Management, Registration requests (`/settings/users/registrations`; `manage_users` is required by the page and by
every API route). Approve needs an explicit role, from the roles the approver may assign (`canAssignRole`: no administration roles and nothing above their own level
unless they are an admin). Reject takes an optional reason (up to 500 characters). Every transition is a single `UPDATE ... WHERE status = <expected>`, so two administrators cannot
both decide a request; the loser gets 409. Nobody can decide their own request. A rejected person cannot simply register again (the same account and request
row are found); an administrator can **Reset** the request to pending.

**Safety rails.** Saving `approval` is refused unless Google sign-in is on and verified and at least one allowed domain exists. New sign-ups are
throttled to 20 per address per hour (on top of the callback's own limit). Turning registration off blocks new requests but does not touch active users
or existing pending requests. Audit events (category `security`): `registration.requested`, `registration.request_decided` (with decision, role, reason),
`registration.request_reset`, `registration.policy_changed`.

**Tests.** `src/app/api/auth/google/registration.db.test.ts` (19 tests, real PostgreSQL and a mock Google provider) covers new allowed-domain users,
disallowed domain, missing or mismatched `hd`, pending and rejected retries, approval with a role, rejection, reset, unauthorized and delegated approval, privilege escalation, concurrent approvals,
concurrent duplicate requests, self-approval, throttling, disabled and invitation modes, OAuth failure, and the audit trail. `src/lib/registration.test.ts` covers the domain rule.

### Rollout

1. Merge and deploy. The migration `20261223000000_registration_requests` only adds one table; `registration.mode` stays `disabled`, so behaviour is unchanged.
2. Check Settings, Authentication & SSO: Google on and verified, allowed domains correct (production: `allofresh.id`).
3. Choose who may approve: admins always can; give a manager the User Management page (`manage_users`) only if they should.
4. Set Registration to **Approval** and save (confirmation required). Test with one Workspace account in an allowed domain, one in another domain (expect "could not sign in"), then approve and reject.
5. Watch Settings, Registration requests, and the audit trail.

### Rollback

- **Fast, no deploy:** set Registration back to **Disabled**. New requests stop immediately; active users are unaffected; pending requests stay and can still be rejected.
- **Code:** `docker tag performance-web:previous performance-web:local` and recreate `web` and `cron` (the `deploy.sh` rollback line). The `registration_requests` table is additive and ignored by older builds.
  Accounts left `pending` or `rejected` are already blocked by older builds (`status` is checked in `getCurrentUser`).

### Screenshots

`docs/screenshots/registration/`: login pending and rejected messages, the requests list, approve and reject dialogs, the history view and the Registration card in Authentication & SSO.

## Login mascot: size limit and sprite-sheet animation

- **Size limit** — `branding.mascot_max_mb` (Settings → Branding → Login mascot), whole MB from 1 to 16, default 5. It applies to the mascot only; the other four images keep their built-in limits. The `brand_assets_size_check` constraint was relaxed to 16 MB for `login_mascot` only (migration `20261224000000_brand_asset_mascot_size`; the constraint is the backstop, the application enforces the configured limit). `next.config.ts` raises `proxyClientMaxBodySize` to 24 MB so a large upload is not truncated by the proxy buffer.
- **Animation** — off by default. The sheet stays a normal static PNG/WebP (animated PNG/WebP/GIF are still refused). Settings give the grid (`columns` × `rows`), speed, a looping row and frame count, and an optional click clip. It is played with CSS `steps()`; devices set to "reduce motion" see the first frame. If the clips do not fit the grid the page shows the plain picture.
- **Rollback** — turn animation off in Branding (instant), or revert the PR. The migration only relaxes a CHECK and is safe to leave in place.
