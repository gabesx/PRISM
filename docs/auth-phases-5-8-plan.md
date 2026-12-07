# Authentication phases 5 to 8: plan for review

Status: **proposal, nothing implemented.** It builds on `docs/auth-foundation.md` (phases 1 to 4 done) and `docs/auth-phase4-design.md`.
Each phase below is split into steps with a stop after each, the same way phase 4 was delivered (4a to 4e).

Standing rules that carry over unchanged:
- Local and uncommitted until you say otherwise: no push, merge, deploy or production migration.
- Existing email/password login, accounts and sessions keep working. Every new capability is **off by default** and is never switched on by a deploy.
- Secrets, tokens, codes and hashes never appear in logs, URLs, audit rows or public APIs. Every security-relevant change is audited in the same transaction.
- Migrations are additive, replayed on a throwaway PostgreSQL 17, and pass the deploy guard.
- Tests that need a database run only against the isolated local PG17. Anything not run is reported as not run.

## 0. What already exists (so we do not rebuild it)

| Already in place | Where |
|---|---|
| `users.status` (`active`/`pending`/`rejected`), enforced at sign-in | schema, `login`, `signIn.ts` |
| Config keys `registration.mode` (phase 5) and `legal.require_terms_acceptance` (phase 6), locked by `ENFORCED_PHASE` | `lib/config/authConfig.ts`, `authPhase.ts` |
| Legal tables with database triggers: versions, publish-only-in-force, append-only acknowledgments | migration `20261105…`, `legalPolicy.db.test.ts`, `lib/legal/effective.ts` |
| Public `/terms` page (activity notice only) and public login config with `registration.mode` and legal version numbers | `app/terms`, `getPublicLoginConfig` |
| Security audit actions already reserved: `registration.*`, `legal.*`, `auth.recovery_link_*`, `user.status_changed`, `user.role_changed` | `lib/audit/security.ts` |
| One-time break-glass CLI and the admin lockout guard | `adminRecovery.ts`, `adminAccess.ts` |
| Settings page rows for registration, shown disabled as "Not available yet" | `AuthSettingsForm.tsx` |
| `securityEventWhere()` and `listSecurityEvents()` for the audit view | `lib/audit/security.ts` |

There is **no email delivery** in the app (no mailer dependency). That shapes phase 5 (see decision D1).

## 1. How many phases are left, and the order

Four: 5 Registration & recovery, 6 Legal, 7 Dynamic login page, 8 Security audit view & regression sweep.

**Recommended order: 6, then 5, then 7, then 8** (not 5, 6, 7, 8). Reason: registration must record terms acceptance
(`policy_acknowledgments.source = 'registration' | 'invitation'`), and the invitation and request pages must show the policy in force.
Building legal first means phase 5 can use it instead of stubbing it. Phase 6 on its own is low risk because enforcement is off by
default. If you prefer the original order, 5 can ship with acceptance shown but not enforced, and 6 completes it; that costs a second pass over the same pages.

## 2. Phase 6: Legal (policy management and acknowledgment enforcement)

Goal: admins manage Terms and Privacy versions; users accept the version in force; enforcement is optional and off by default.

| Step | Scope | Output |
|---|---|---|
| 6a | **Policy service and API.** Create draft, edit draft, discard draft, publish with `effective_at` (future allowed, past not), withdraw while still future-dated. Thin layer over the existing triggers; every action audited (`legal.draft_saved`, `legal.published`, `legal.withdrawn`). `manage_settings` plus recent reauthentication for publish and withdraw. | `lib/legal/*`, `/api/settings/legal/*`, DB tests |
| 6b | **Legal & Compliance page** (`/settings/legal`, Security & Access): per document, version history, draft editor with preview, publish dialog stating the effective date and what happens (users must re-accept only if enforcement is on). Unsaved-changes guard. | page + component, nav entry, label test |
| 6c | **Public policy pages.** `/terms` and a new `/privacy` render the version in force (sanitised text, never raw HTML), with the existing activity notice kept as the fallback when no version is published. Login page links already follow the public config. | `app/terms`, `app/privacy` |
| 6d | **Acceptance flow and enforcement.** `/accept-terms` page (records `terms_acceptance`, plus `privacy_notice_viewed` as a separate row) and a guard that sends signed-in users who have not accepted the version in force to it, **only when `legal.require_terms_acceptance` is on**. Guard lives in the layout and an API guard (the proxy cannot reach the database cheaply per request). Exempt: logout, the accept page and its API, the public pages, `/settings/account` while a forced password change is pending. A new version in force re-prompts everyone. Enabling needs a confirmation that states how many active users will be prompted. | guard, page, `ENFORCED_PHASE` 6, DB tests |
| 6e | **Docs, rollback note, regression pass** for steps 6a to 6d. | docs, runbook |

Security requirements: acknowledgments are append-only and bound to the version id and content hash; the accept endpoint
ignores any version the client names and records only the one in force; no user can accept on behalf of another; enforcement
cannot lock out administrators (the accept page is always reachable, and the break-glass CLI does not depend on it).

Tests: trigger behaviour through the API (back-dating refused, published immutable, withdraw only while future), enforcement
matrix (on/off, new version, exempt paths, API guard returns 403 with a machine-readable reason), concurrent accept is idempotent, the guard never loops.

Not in scope: optional consents beyond the table's `optional_consent:<key>` shape (no UI), translations, PDF export.

## 3. Phase 5: Registration and recovery

Goal: an admin controls how new accounts arrive and can recover accounts, all off by default (`registration.mode = disabled`).

| Step | Scope | Output |
|---|---|---|
| 5a | **Shared one-time-token primitive.** Table `auth_tokens` (purpose, hash only, subject, expiry, consumed, issuer), atomic single-use consume, attempt limit, purge in cron. Used by 5b to 5d. Raw token shown once. | migration, `lib/authTokens.ts`, DB tests |
| 5b | **Admin-issued recovery links and administrator-assisted Google linking.** Issuer needs `manage_users` and a recent reauthentication; token valid 1 hour; the recovery page sets a new password (bumps `session_version`, revokes sessions) or, for a passwordless account, lets the user link Google after proving the token. Recovering an **admin** account needs a different admin as issuer; a sole admin uses the host CLI. "Forgot password" shows the same answer whether or not the account exists and issues nothing by itself (an admin issues the link). | routes, `/recover/[token]` page, user-row action, DB tests |
| 5c | **Invitations.** Admin invites one email with role and scopes; link valid 72 hours, single use. Accept page sets a password or signs in with Google (exact verified email must match), records acceptance of the policy in force. No role or scope can be chosen by the invitee. | `invitations` table, routes, `/invite/[token]` page |
| 5d | **Access requests and approval.** With mode `approval`, a visitor (or an unknown Google sign-in that passes the domain rule) creates a `pending` user, never a session. Admin queue: approve (choose role, default `user`) or reject, with a reason; both audited. Requests are rate limited per address and per email and answer identically for new and existing emails. | `/settings/users` queue, routes |
| 5e | **Registration policy settings.** Unlock `registration.mode` (`disabled`/`invitation`/`approval`) in Authentication & SSO, replacing the disabled rows; changing it is confirmed and audited; sign-in resolution gains the three registration branches from the phase 4 design table. Default role stays `user`. | `ENFORCED_PHASE` 5, settings UI |
| 5f | **Docs, rollback note, regression pass.** | docs, runbook |

Security requirements: tokens are 256-bit random, only SHA-256 stored, compared by lookup of the hash; every consume is one atomic
UPDATE; issuance and use are audited without the token; links are never logged and are shown once in the admin UI; Google is
never a way to create a privileged account (role comes from the invitation or the approving admin only); the lockout guard
covers every new way an admin account can lose access.

Tests: expired, reused, wrong-purpose and concurrent tokens; a sole admin cannot be recovered through a link; mode matrix
(disabled/invitation/approval) for password and Google paths; pending users never get sessions; enumeration (identical
responses and comparable timing); throttles; audit rows contain no token.

Not in scope: sending email (see D1), self-service password reset without an admin, Microsoft SSO.

## 4. Phase 7: Dynamic login page

The foundation doc lists this phase with no detail, and a large part already exists: the login page is rendered from the public
config (name, colours, logo, theme, methods) and the settings page previews it live. What is left is making the page follow the
state the other phases create. Proposed scope (to confirm in D2):

| Step | Scope |
|---|---|
| 7a | The page reflects registration mode: "Request access" (approval), "Have an invitation?" (invitation), nothing (disabled); links to `/privacy` and `/terms` follow the versions in force; "Forgot your password? Ask an administrator" copy with no account lookup. |
| 7b | Method layouts: password only, Google only, both; correct focus order and error placement; accessibility pass (labels, contrast with any brand colour, keyboard, reduced motion); small-screen layout. |
| 7c | Public config hardening: nothing new is exposed without being listed, cached responses carry the asset hash, and an unreadable config falls back to the built-in page. |
| 7d | Preview parity: the Settings preview renders every combination from the same component; markup tests lock the combinations. |

This phase has no migration and no new secrets. If you would rather not have it as a separate phase, 7a folds into 5 and 6
and 7b to 7d fold into 8. That is my slight preference, since it removes a mostly-polish phase.

## 5. Phase 8: Security audit view and full regression sweep

| Step | Scope |
|---|---|
| 8a | **Security Audit page** (`/settings/security`, admin): reads only `securityEventWhere()`, newest first, cursor pagination, filters (action group, actor, resource, date range), human-readable summaries, details redacted again on read, no export of raw rows. Page-visit analytics stay out. The "no audit page" gap noted on the Authentication page is closed with a real link. |
| 8b | **Event coverage check:** a test that lists every `SECURITY_ACTIONS` entry and proves each is written by some code path; missing or unused actions fail the build. |
| 8c | **Regression sweep:** the full unit and database suites on a fresh PG17, migration replay and drift, a role-by-role access matrix for every route added in phases 4 to 8, the proxy's public-path list, lint, type check and production build. |
| 8d | **Operational sign-off checklist:** CI wiring of the database tests and migration replay, an end-to-end `docker/deploy.sh` run, testing on a restored production-like PG17 copy, and the real-Google staging test. These need your explicit go-ahead because they touch CI, Docker or production-shaped data. |
| 8e | **Final docs:** one auth overview, the runbook, rollback guidance across all boundaries. |

## 6. Cross-cutting items

- **Migrations:** 5 adds `auth_tokens`, `invitations` and the access-request fields; 6 adds none (tables exist); 7 none; 8 none. Each is additive.
- **Rollback boundaries:** extend `check-rollback-floor.ts` for pending users, open invitations and enforcement state; document what an older build ignores.
- **Registry gating:** each phase bumps `ENFORCED_PHASE` only after the protections for its keys exist (as 4.4 did).
- **Nav:** `/settings/legal`, `/settings/security` join Security & Access; labels, section map, activity routes, feature list (not hideable) and tests updated each time.
- **Unchanged limits:** the Google real-world checks, CI wiring, deploy run and restored-copy test remain open until you approve phase 8d.

## 7. Decisions needed from you

| # | Decision | Recommendation |
|---|---|---|
| D1 | The app cannot send email. How should invitation and recovery links reach people? | Admin copies the one-time link from the UI and sends it themselves (Slack, chat). Adding a mail provider is a separate project. |
| D2 | Keep phase 7 as its own phase or fold it into 5, 6 and 8? | Fold it in. |
| D3 | Phase order: 6, 5, 7, 8 or the original 5, 6, 7, 8? | 6 first. |
| D4 | Should "Request access" be public (rate limited) or Google-only (unknown Google account passing the domain rule creates the pending request)? | Both are small; start with Google-only, since it has a verified email and no new public form. |
| D5 | Enforcement of terms acceptance: when turned on, should existing users be prompted at next page load or at next sign-in? | Next page load (the guard is cheap and a new version reaches everyone). |
| D6 | May invitations carry scopes (performance visibility) or only a role? | Role and scopes, chosen by the inviting admin, as in the foundation design. |
| D7 | Audit page retention: show everything in the table, or the last N days with a "load older" step? | Everything, cursor-paginated. |

## 8. What I need from you to start

Answers to D1 to D7 (or "use your recommendations"), then approval of the first step, which would be **6a** if you accept the
recommended order. I stop after each step with the changed files, tests run and not run, and what is still unverified.
