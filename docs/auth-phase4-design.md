# Phase 4 design: Authentication & Google SSO

Status: **approved with security requirements; steps 4a to 4e are implemented** (see `docs/auth-foundation.md`; 4d and 4e were built together on request, with Google still off by default). It builds on `docs/auth-foundation.md`.

Step numbers double as the `phase` of a setting in the config registry: 4.1 = 4a (session and attempt limits are writable), 4.4 = 4d/4e (every Google, password-method and domain setting stays locked until then).

## 0. Scope and proposed delivery split

Google OIDC only. Email/password stays, enabled by default. Linking an existing email/password account to Google must never
create a duplicate user, and a verified email match must never be enough to link.

Phase 4 is large; to keep each review small it ships as five steps, each ending with a stop:

| Step | Content | Visible change |
|---|---|---|
| 4a | `user_sessions`, `jti`, idle and absolute timeouts, legacy-token transition, revocation, hourly purge | none by default (idle off, 7-day lifetime) |
| 4b | DB-backed throttle, configurable attempt limits, the admin-access-path guard, the break-glass CLI | none by default |
| 4c | OIDC flow: start, callback, flow state, provider test and verification (**`user_identities` moved to 4d**, with linking) | Google still off |
| 4d | Linking: link challenge, reauthentication, unlink, set password, SSO-only handling, login button | Google on only after an admin verifies and enables it |
| 4e | Authentication & SSO settings page (your reference design) | admin UI |

## 1. Google OIDC flow and callback

**Library:** `openid-client` v6 (maintained, certified OIDC client): discovery, PKCE, state, nonce, and ID-token validation
(signature via Google's JWKS, `iss`, `aud`, `exp`, `iat`, `nonce`). New dependency; pinned to a release at least two weeks old.
**Issuer is a constant** (`https://accounts.google.com`), not admin-editable, so discovery cannot be pointed at another host
(no SSRF, no mix-up between providers). Scopes: `openid email profile`. Client ID is a setting; the client secret is already
encrypted at rest (`secretBox`) and never leaves the server.

**Start** `POST /api/auth/google/start` `{intent: "login" | "link" | "reauth" | "test", invite?}` returns `{url}`; the page
navigates to it. POST (not a plain link) so a third-party page cannot start a flow in someone's browser. Rate limited per IP.
The server:
1. creates a row in `oidc_flows`: `id`, `intent`, `state_hash`, `nonce`, `code_verifier` (encrypted), `user_id` and
   `session_id` for link/reauth/test, `next_path` (validated with `safeRedirectPath`, stored server-side, never in `state`),
   `binder_hash`, `expires_at` = now + 10 minutes;
2. sets cookie `oidc_flow` = a random 256-bit binder: `HttpOnly`, `Secure` in production, `SameSite=Lax` (Strict would be dropped
   on the cross-site redirect back from Google), path `/api/auth/google`, 10 minutes. The flow row stores only its hash, so the
   callback only works in the browser that started it;
3. builds the authorization URL: `response_type=code`, `code_challenge` (S256), `state`, `nonce`; `prompt=select_account` for
   login/link, `prompt=login` plus `max_age=0` for reauth; `hd` only as a hint to Google (never trusted).

**Callback** `GET /api/auth/google/callback?code&state`, in this order (cheap and non-oracular checks first):
1. rate limit per IP (separate budget);
2. read the `oidc_flow` cookie, then **atomically consume** the flow:
   `UPDATE oidc_flows SET consumed_at = now() WHERE id=$1 AND consumed_at IS NULL AND expires_at > now() AND state_hash=$2 AND binder_hash=$3 RETURNING *`.
   No row means failure. This is the replay and CSRF barrier: a callback URL works once, once, in one browser;
3. if Google returned `error=` (for example `access_denied`), fail;
4. exchange the code with the stored PKCE verifier and the client secret, and validate the ID token (library: signature, `iss`,
   `aud`, `exp`, `nonce`; plus our checks: `sub` present, `email` present, `email_verified === true`, `azp` equals the client ID
   if present);
5. **domain policy:** when `auth.allowed_domains` is non-empty, the email's domain **and** the signed `hd` claim must both be in
   the list. `hd` is required because a consumer Google account can hold an address at a company domain; only a Workspace
   account carries `hd`;
6. run the state machine (section 2) on the verified `(sub, email, hd)`;
7. on success, create the session (section 4) and redirect to `next_path`.

Every failure ends in one generic redirect (`/login?error=sso`), never naming the cause to the browser. The specific reason
code goes to the security audit (`auth.sso_failed`), without the code, token, state or URL. Access logs must not record the
callback's query string (checked as part of 4c).

**Test intent** is how an admin proves the provider works: the same flow, no session created. It succeeds only if an admin is
signed in, the flow is bound to that admin, and the ID token validates. It records `auth.google.verified_at` and a
fingerprint (hash of client ID, secret and redirect URI). Changing any of those resets verification and switches Google off.

## 2. Account-linking state machine

Identity key: `(provider="google", subject=sub)`. Unique on that pair; unique on `(user_id, provider)` for the first release
(one Google identity per user; dropping the second constraint later allows more). Email is informational only.

**Intent `login` (signed out), after a valid, policy-passing ID token:**

| Situation | Result |
|---|---|
| Identity exists, user active | session |
| Identity exists, user disabled, pending, rejected or soft-deleted | deny, audited, no session |
| No identity; **a user with that email exists and is active** | **no link and no session.** A `link_challenge` is created (bound to this browser by cookie, 10 minutes, single use, 5 attempts) and the visitor is sent to the link page (see below) |
| No identity; email matches a non-active user | deny |
| No identity; no user with that email | registration policy (phase 5): `disabled` denies; `invitation` needs a valid invitation for that exact verified email; `approval` creates a `pending` user, no session |

**Link challenge (the proof of ownership that email alone cannot give):** the page says an account with this email exists and
asks for **that account's password** (`POST /api/auth/google/link-confirm`). It uses the same per-account and per-IP throttle
as sign-in, so it cannot be used to guess passwords faster than the login form. On success, in one transaction: insert the
identity (unique indexes decide any race), consume the challenge, create the session, audit `auth.identity_linked`. After that,
Google sign-in resolves to the same user id with no password prompt. An account with no password has no way to prove itself
here; it needs the administrator-approved path (phase 5, with recovery links).

**Intent `link` (already signed in, from My account):** requires **recent reauthentication** (section 2.1). The flow is bound to
the user and the session; the callback must find the same signed-in session. The Google account may have a different email
(the user proved they control the app account), but the domain policy still applies. Fails if the user already has a Google
identity or the `sub` belongs to another user ("already linked to another account").

**Unlink:** signed in, recent reauthentication, and refused unless another usable method remains (a password hash exists and
password login is effectively enabled). An SSO-only user must set a password first.

**Set a password (SSO-only user):** reauthenticate with Google (intent `reauth`), then set; this bumps `sessionVersion`, which
signs out their other sessions. This replaces the current "no password" 422 on change-password.

### 2.1 Reauthentication

`user_sessions.reauth_at`, valid for 5 minutes. Set by entering the current password (`POST /api/auth/reauth`), or by completing
a Google `reauth` flow whose ID token has the identity's own `sub` and an `auth_time` after the flow started. Required for:
link, unlink, set password, and removing or changing any sign-in method.

**Edge cases:** Google email changes (the `sub` is stable, so the same user; the app email is never auto-updated); the same person
with two Google accounts (second is refused); a recycled address (a new `sub` with an old email hits the link challenge and
needs the account's password); two browsers racing to link the same `sub` (unique index; the loser gets the same generic
failure); a user deactivated after linking (denied at every request, not only at sign-in); a soft-deleted user keeps the
identity row, so that `sub` cannot be re-linked to someone else until an admin removes it.

## 3. Existing-account and SSO-only behaviour

- **Existing email/password users** keep everything: user id, role, permissions, scopes, history. Linking adds a method.
- **SSO-only users** (`password_hash` NULL) cannot sign in by password; the login response is the same generic message as for
  an unknown email, and a dummy bcrypt comparison equalises timing (today an unknown email returns before bcrypt, which is a
  small enumeration signal; fixed in 4b for both cases). Change-password explains there is none; set-password needs reauth.
- **Admin tools:** the user list shows which methods each account has; an admin can reset a password (also for SSO-only users,
  who then have one), unlink an identity (same last-method rule), and deactivate (immediate).
- **New SSO accounts** only through the registration policy, always role `user`, `pending` until an admin picks role and scopes.
- **`mustChangePassword`** is still enforced on SSO sessions (a temporary password stays guessable until replaced).

## 4. Session migration and revocation

**`user_sessions`** (`id uuid` = the JWT `jti`, `user_id`, `created_at`, `last_seen_at`, `reauth_at`, `revoked_at`,
`auth_method`, `ip_hash`). The cookie stays an HS256 JWT carrying `sub`, `sv`, `mcp`, `jti`. `getCurrentUser` (already memoised
per request) additionally rejects a session when: its row is revoked; now is past `created_at + absolute_minutes`; or now is past
`last_seen_at + idle_minutes` (0 = off). The proxy stays database-free and checks only the signature.

- **Activity update:** `last_seen_at` is written at most once a minute per session (`UPDATE … WHERE last_seen_at < now() - 1 min`),
  and by the activity beacon, so idle time is not measured by JWT expiry.
- **Config changes** are read live and judged against stored timestamps: shortening a limit applies to existing sessions at their
  next request; lengthening only helps sessions that have not expired. No mass invalidation. "Sign out everyone" (confirmed)
  bumps every `sessionVersion` and revokes every row.
- **Revocation:** logout revokes its row; password change and admin reset bump `sessionVersion` (every session of that user);
  role/status changes take effect at once because the user row is read on every request; deactivation is immediate.
- **Legacy cookies (no `jti`):** accepted only during a bounded transition: until their own `exp` (at most 7 days from issue)
  and not past `session.legacy_until`, set at deploy to deploy time + 7 days. Original expiry is preserved. **No row is created
  for them**, so first access after deploy is not treated as activity; the idle limit does not apply to them; the absolute
  limit is measured from their `iat`; `sessionVersion` revocation still applies. After the cutoff they are rejected. Tests:
  valid, expired, revoked-by-version, and past-cutoff legacy tokens.
- **Fixation:** every sign-in mints a new `jti`; reauthentication keeps the session and updates `reauth_at`.
- **Hygiene:** the hourly cron deletes rows past absolute lifetime and old revoked rows, and expired flows and challenges.

## 5. Administrative recovery and lockout prevention

**Invariant:** after any change, at least one active, non-pending admin must have a *working path*: (password login enabled and
a password hash) **or** (Google effectively enabled and verified, an identity linked, and the email domain allowed).
`assertAdminAccessPath` evaluates this on the *proposed* state inside the same transaction as the change, under a transaction
advisory lock (`pg_advisory_xact_lock`) so two admins cannot each remove the other's path concurrently. It guards:
turning password login off, turning Google off or changing client ID/secret/domain list, unlinking an identity, and changing a
user's role, status or deletion.

- **Enabling Google** requires: a verification on record whose fingerprint matches the current settings, and a verifying admin
  who is still active with a linked identity (so the path has been exercised by a real admin).
- **Disabling password login** additionally requires that path to exist for at least one admin, and warns when only one does.
- **Provider failure at run time** (Google outage, revoked secret): password login still works when enabled. If it is off, the
  break-glass below applies.
- **Break-glass 1, `AUTH_FORCE_PASSWORD_LOGIN=1`** (approved semantics): turns the password method back on, nothing else.
  Credentials, account status, RBAC, rate limits and session validation all still apply. Shown in a banner while active.
- **Break-glass 2, host CLI** `scripts/performance/reset-admin-password.ts --email … `: run on the host with database access,
  prints a one-time temporary password, sets `mustChangePassword`, bumps `sessionVersion`, writes an audit row naming the OS
  user. This is the only route for a sole admin who has lost every method. No network surface.
- Admin-account recovery links (phase 5) additionally require a *different* admin to issue them, after that admin
  reauthenticates.

## 6. Schema changes (one additive migration, written and replayed on a throwaway PostgreSQL)

| Table | Columns and constraints |
|---|---|
| `user_identities` | `id`, `user_id` FK, `provider`, `subject`, `email_at_link`, `linked_at`, `last_login_at`; **unique(provider, subject)**, **unique(user_id, provider)** |
| `user_sessions` | as section 4; index (user_id, revoked_at); index (created_at) for the purge |
| `oidc_flows` | `id uuid`, `intent` CHECK, `state_hash`, `nonce`, `code_verifier_enc`, `binder_hash`, `user_id?`, `session_id?`, `next_path`, `invite_id?`, `created_at`, `expires_at`, `consumed_at` |
| `link_challenges` | `id uuid`, `binder_hash`, `provider`, `subject`, `email`, `hd`, `attempts`, `created_at`, `expires_at`, `consumed_at` |
| `auth_throttle` | `key_hash` PK, `window_start`, `count`; atomic `INSERT … ON CONFLICT DO UPDATE` increment (survives restarts and instances, unlike the in-memory limiter) |

New settings: `auth.google.verified_fingerprint`, `auth.google.verified_by`, `session.legacy_until` (written by the system only).
No change to `users`. Roll-back floor: SSO-only users (NULL hash) exist only after 4d; `npm run perf:check-rollback-floor` reports it.

## 7. Threat model

| Threat | Mitigation |
|---|---|
| **Account takeover by email match** (attacker holds a Google account with the victim's address) | an email match never links; linking needs the account's password (or a signed-in reauthenticated session); `email_verified` required |
| Takeover via unverified email, or via a company-domain address on a consumer Google account | `email_verified === true` required; `hd` claim required when domains are set |
| Attacker's own Google Workspace claiming the domain | `hd` must equal an allowed domain, from the signed token |
| Login CSRF / forced login into the attacker's account | state + PKCE + flow bound to the starting browser by cookie; callback atomically single-use |
| Authorization-code injection / interception | PKCE S256; code useless without the stored verifier |
| Callback or ID-token replay | single-use flow row; `nonce`; `exp`; one provider and a fixed issuer (no mix-up) |
| Link CSRF (attacker's Google linked to the victim) | link starts by POST, bound to user and session, needs recent reauthentication; callback must match that session |
| Session fixation | new `jti` on every sign-in |
| Open redirect | `next` validated and stored server-side |
| Identity collision / races | unique indexes; transactional insert; loser fails generically |
| Changed or recycled Google email | identity keyed on `sub`; a new `sub` goes through the link challenge |
| Brute force through link-confirm or reauth | shared throttle with login; challenge burns after 5 attempts |
| User enumeration | uniform responses; dummy bcrypt for missing hash and unknown email; generic SSO failure |
| Token or secret leakage | secrets only in encrypted settings; no code/token/state in logs or audit (redaction tests); callback query not logged |
| SSRF via discovery | issuer is a constant, not configurable |
| Admin lockout / downgrade | section 5 guard under an advisory lock; verification before enabling; break-glass paths |
| DoS on flow creation | per-IP limits; TTL and purge; bounded rows |
| IdP compromise, a compromised Google admin | out of scope; domain list and `hd` limit blast radius; admins keep a password path |

## 8. PostgreSQL integration-test requirements

Run on an isolated **PostgreSQL 17** (see "decisions": local instance or CI service; never the production Colima or database) with a
**mock OIDC provider** (a local HTTP server serving discovery, JWKS and signed tokens; the issuer is a constant, so tests inject
the provider through a dependency seam, not a production-reachable override).

- Migration replay and drift on PG17; the Phase 1 trigger suites on PG17; the existing `signoff.db.test.ts`.
- **Races:** N parallel callbacks with the same state yield exactly one success; N parallel link attempts for one `sub` yield one
  identity; two subs for one user yield one; concurrent consume of a challenge; parallel `last_seen_at` updates.
- **Lockout guard under concurrency:** two admins each removing the other's path at once leave at least one.
- **Sessions:** idle and absolute expiry with a controlled clock; revoked rows; `sessionVersion` bump; the four legacy-token
  cases; purge.
- **Callback validation matrix:** bad state, nonce, `iss`, `aud`, expiry, `email_verified=false`, missing `hd`, wrong `hd`,
  wrong binder cookie, expired and reused flow, provider `error`.
- **State machine:** every row of section 2, including disabled, pending, soft-deleted, recycled email, email changed at Google.
- **Secrets:** nothing in audit rows, logs or API responses (redaction fuzz).
- **Rollback:** apply, create an SSO-only user, run the previous build's login against it (documents the floor), and the
  feature-disable switches.
- Not testable without Google: the real consent screen and real tokens. A manual staging checklist covers that.

## 9. Rollback and feature-disable

1. **Setting off:** `auth.google_enabled=false` hides the button and makes start/callback refuse; identities are kept.
2. **Hard kill:** `AUTH_SSO_DISABLED=1` (environment, no database needed): start and callback return 404 and the public config
   reports Google off. For use when the settings page itself is unreachable.
3. **`AUTH_FORCE_PASSWORD_LOGIN=1`** and the host CLI for lost admin access (section 5).
4. **Redeploy the previous image:** the migration is additive and the new tables are ignored by older builds. Two caveats:
   older builds cannot handle NULL password hashes (check with `perf:check-rollback-floor`), and older builds do not read
   `user_sessions`, so per-session revocation and idle limits stop applying (global `sessionVersion` revocation still works).
5. **Staged enablement:** migrate first, deploy with Google off (4a to 4d change nothing visible), then configure, run the test
   flow, link your own admin, and only then enable. Session limits default to today's behaviour.
6. Migrations are forward-only; the new tables are dropped, if ever, by a later explicit migration after the feature is retired.

## 10. Decisions needed before implementation

1. **`openid-client`** as a new dependency (recommended).
2. **Require the `hd` claim** whenever allowed domains are set (recommended).
3. **Reauthentication window** of 5 minutes (recommended).
4. **Empty domain list** allowed (anyone may attempt; nobody gets in without linking or the registration policy). Recommended, with a warning shown.
5. **Administrator-approved linking** (for accounts with no password) deferred to phase 5 with recovery links (recommended).
6. **SSO sessions still honour `mustChangePassword`** (recommended).
7. **DB-backed throttle table** instead of extending the in-memory limiter (recommended).
8. **Delivery split 4a to 4e** with a stop after each (recommended).
9. **Isolated PostgreSQL 17 provisioning:** (a) you authorise installing PostgreSQL 17 locally (for example `brew install postgresql@17`, data directory in a scratch folder, no service) and I run the suites there, or (b) CI service container only, and I report the checks as not executed locally. Neither touches the production Colima or database.


## 11. Implementation notes from 4c (where the build refines this design)

- `user_identities` is created in 4d, with the linking it serves; 4c has no table that could hold an identity.
- The callback is NOT a public path yet: in 4c only the signed-in administrator's test completes, so it sits behind the normal
  proxy check. 4d must make it public for the signed-out login intent.
- The flow also records a fingerprint of the provider configuration; a callback under a different configuration is refused.
- openid-client does not verify an ID token's signature when it comes from the token endpoint; step 4c verifies it explicitly with
  jose (design section 1 assumed the library did).
- Enabling Google (4d/4e) must require a provider state of `verified` (fingerprint matches, under 30 days old).

## 12. Implementation notes from 4d and 4e (where the build refines this design)

- Reauthentication has two forms, both writing the server-side `user_sessions.reauth_at`: the account password (`POST /api/auth/reauth`, and the link-confirm step) and a fresh Google login (`prompt=login`, `max_age=0`, a current `auth_time` required in the verified token, same `sub` as the linked identity).
- Linking has two entries: the sign-in page (matching address, then the password, via a hashed-token `link_challenges` row with five tries) and My account (signed in, recent reauth). Before Google is enabled for everyone, an administrator can connect their own account once the provider is verified; enabling Google requires that the verifying administrator has done so.
- `googleEnableBlockers()` is the single definition of "may be enabled": state `verified`, witness administrator still active and linked. `isGoogleOperational()` is the single definition of "is on": enabled, verification matching the current configuration, no kill switch. A verification that merely ages does not switch a running Google off (the settings page shows it as stale instead).
- Changing the provider (client ID, secret, domains) switches Google off in the same transaction; narrowing the domains is refused if no administrator would remain able to sign in.
- Administrator-assisted linking for accounts with no password, registration, legal enforcement and Microsoft remain Phase 5 and later.
