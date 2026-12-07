# Release: sign-off hardening (migration 20261031)

> **Superseded deployment notes (2026-12-03).** Production moved from Vercel + hosted Supabase to the self-hosted Docker stack on 2026-10-28. Any Vercel or Supabase step below (deploy via Vercel, `vercel env`, Vercel cron, Supabase pooler) is historical. For current procedures see `docs/ops/runbook.md`.

What this release changes, what has and has not been verified, what still blocks it, and how to ship and undo it. Every check is
marked **PASSED** (run, with where and how), **NOT RUN** (needs an environment that was not available, with the exact commands), or
**UNVERIFIED**. Nothing here has touched a shared or production database; steps marked **operator** need someone with that access
and an explicit go-ahead.

## What ships

**Sign-offs** (`docs/plan-workload.md`, "Sign-offs" has the full rules)
- Boxes are authorized by a linked user id, not by display name: new nullable columns `creator_user_id`, `verifier_user_id`,
  `approver_user_id` on `workload_analysis_profiles` (`prisma/migrations/20261031000000_workload_analysis_signatory_users`, additive,
  no backfill, no default).
- An employee may be Creator on their own form. Only an admin may replace or remove a signatory who has already acknowledged. A
  non-admin cannot name themselves, or the person the form is about, as Verifier/Approver.
- When a box changes hands its acknowledgements go in every year. Linking a box that had no link keeps an acknowledgement only if
  its recorded actor id is the newly linked user and its recorded content version is still current; a display name is never proof.
- Every assignment change is written to `audit_logs` (`workload_analysis.signatory_changed`: who, when, role, previous and new
  user ids, acknowledgements removed or kept with reasons).
- Saves and ticks for one person are serialized (transaction + Postgres advisory lock); a tick must carry the form version it was
  given on (409 if the form changed since).

**Visibility**
- New setting `performance.unrestricted_when_roster_empty` (Settings → General), **off by default and never enabled automatically**.
  With the squad pool and **no roster members**, accounts without a visibility scope now see **nobody** unless it is on. Admin accounts
  keep seeing everyone. Pool `all`, any configured scope, an empty or unreadable scope, and "roster has members but none matched" are
  unchanged or fail closed.

**Other**
- QA Rituals: refined in-progress times say when they are unavailable, keep what loaded, retry failed batches only, and honor
  `Retry-After` with bounded retries. The in-progress endpoint is scoped, validated and rate limited. `GET /api/settings/config` is
  allow-listed. A visibility scope that is stored but unreadable sees nobody.
- Rate limiting warns when it is not shared (see Upstash below). CI: `next build`, migration replay + drift on PostgreSQL 15,
  database tests, a specific audit gate.

## Verification status

| Check | Status | Where and how |
|---|---|---|
| Unit and behavior tests (94 files, 1510 tests), `tsc`, lint (0 errors, 1 pre-existing warning), `next build` with CI's placeholder env, audit gate | **PASSED** | clean copy of the branch, Node 24 |
| Migration replay from empty, schema drift, history rule vs `main` (`scripts/ci/check-migrations.sh`) | **PASSED** | PostgreSQL 15, disposable local container |
| Database tests, 12, incl. 200 save/tick races, lock exclusion, rollback releases the lock, audit rows, link rules (`npm run test:db`) | **PASSED** | PostgreSQL 15, direct connection; leaves 0 rows; fails when the lock is removed (checked) |
| The same 12 tests **through a transaction pooler** | **PASSED, as a stand-in** | PgBouncer 1.26.1, `pool_mode=transaction`, 4 server connections, `pgbouncer=true`, 100 races. **Not Supabase's pooler.** |
| The same tests through **Supabase's** pooler, staging | **NOT RUN** | no authorized staging access; procedure below |
| Browser: sign-off flows (32 checks), QA overlay (23 + 1), empty roster and the setting (12), settings pages for admin, manager, supervisor, plain user, no secret in any response | **PASSED** | production build against the disposable database, headless Chrome |
| Rate limit shared across two real app instances, per-instance without Redis, Redis-failure fallback and its log lines, production warning | **PASSED, against a local Upstash-compatible Redis** | `scripts/release/check-rate-limit.ts`; local Redis + REST proxy |
| Upstash configured in the deployment, limits shared across its real instances | **NOT RUN** | no access to the deployment's environment; procedure below |
| GitHub Actions run of the new workflow | **NOT RUN** | the YAML parses and every script and failure path was run locally; it needs a PR |

## Blockers

### Merge blockers
1. **CI green on GitHub** for the pull request (jobs `check`, `migrations`, `audit`, `merge-order`). Evidence: the PR's checks page.
2. **Human review** of the diff, in particular `src/app/api/performance/workload-analysis/profile/route.ts` and `workloadAnalysis.ts`.

All policy questions are decided and implemented: nothing else blocks the merge.

### Deployment blockers
1. **Supabase pooler check on staging: NOT RUN.** Evidence to close: the output of the staging procedure below with 12/12 passing and
   the cleanup query returning 0.
2. **Shared rate limiting: NOT RUN.** Evidence to close: `check-rate-limit.ts config` PASS for the deployment's variables, and
   `instances` PASS in 5 of 5 runs against the deployed URL (procedure below).
3. **Migration first.** Evidence: `prisma migrate status` against the target database reports up to date before the code deploys.
4. **Roster check (behavior change).** If production's squad roster is empty, deploying takes dashboard visibility away from
   scope-less non-admin accounts until a roster exists, the pool is `all`, or the new setting is turned on. Evidence: Settings → Team
   roster is not empty, or an admin has decided (and the setting or pool reflects it).
5. **A restore point** taken before the migration (operator).

### After deploy (not blocking)
- Smoke checks (Deploy, step 4) and the coordinated signatory linking described next.

## Existing forms: the transition

Forms saved before this release have signatory **names** but no linked account, and their acknowledgements record at most a display
name. Historical acknowledgements are **not** treated as valid for a linked signatory.

1. **Until linked, an unlinked box is admin-only.** Nobody but an admin can tick or untick it. Existing ticks stay visible on the
   form (with who and when, as recorded) so nothing disappears on deploy, but they are old records, not verified acknowledgements.
2. **Linking** happens when an admin clicks **Save details** on the form (enabled on an untouched form while a named signatory is
   unlinked). The server links each name that resolves to exactly one active user. Two accounts with one name, or none, stay unlinked.
3. **At that moment, every acknowledgement on a box being linked is removed unless its recorded actor id is the newly linked user and its recorded
   content version still matches the form.** Acknowledgements from before this release have neither, so they are all removed. An
   acknowledgement an admin gave on an unlinked box is removed too (the actor is not the signatory). The admin is told at once ("N earlier
   acknowledgements could not be verified … must be given again"), and the form's hint warns before saving.
4. **Who coordinates.** The admin who links decides when: link a form only when its signatories are ready to acknowledge again,
   and tell them (the app does not notify anyone). After linking, each signatory opens the form and ticks their own box; the form shows
   whose box is waiting. Until they do, the box reads "Not acknowledged": **an approval is not in force until it is re-given.**
5. **Historical evidence is kept, outside the form.** The removed acknowledgements are written to `audit_logs` in the same transaction as
   the link, as `workload_analysis.signatory_changed` (kind `linked`; each removed entry with year, role, time, the name recorded then,
   the recorded actor id if any, and the reason: `actor_unknown`, `actor_mismatch`, `version_unknown`, `version_changed`). The original
   `workload_analysis.acknowledged` rows (who ticked, when, which role and year) are never deleted. PDFs and CSVs exported earlier
   are the other record; export the form before linking if a copy of the current ticks is needed.

   ```sql
   -- every acknowledgement removed from a person's form, with why (operator, read-only)
   SELECT created_at, user_id AS changed_by, details::json->>'role' AS role, details::json->'removedAcks' AS removed
     FROM audit_logs
    WHERE action IN ('workload_analysis.signatory_changed', 'workload_analysis.acknowledgements_cleared')
      AND (details::json->>'jiraUserId')::int = <jira_user_id>
    ORDER BY created_at;
   ```
6. Nothing here re-validates an old tick by guesswork: a name that matches exactly one user is still not proof.

### Optional cleanup
- The QA overlay never retries on its own beyond the bounds (3 tries for a 429 within 20 s, one retry for a server error); after that
  only the user's Retry asks again. That is deliberate; a background poll could be added if wanted.
- `change-password` has no rate limit; the browser page title is still "Create Next App"; the lint warning at
  `GeneralSettingsForm.tsx:821`; the stale `graphify-out` report; oversized components. None were touched.
- Link existing forms with a one-off script instead of by hand.

## Order is not optional: migration first, then code

The new code selects the new columns on every read of a profile. Deployed before the migration, **every Workload Analysis page and
save fails** with Prisma `P2022` (reproduced on a scratch database). The previous release's client, run against the migrated table,
reads and writes normally and ignores the new columns (also verified), which is what makes the rollback below safe. The new setting
needs no migration: it is stored in the `settings` table only if an admin saves it, and absent means off.

## Deploy (operator)

1. **Read-only checks.** A restore point exists. `DIRECT_URL` is the database's **direct** connection. `npx prisma migrate status`
   shows only `20261031000000_workload_analysis_signatory_users` pending (or the six migrations `20261026`–`20261031` if the earlier
   five were never applied); stop if it reports an unknown, failed or missing migration. Production's roster is checked (blocker 4).
2. **Migrate:** `npm run db:migrate` (= `prisma migrate deploy`) from a trusted machine. Never `migrate reset` or `migrate dev`. It is a
   metadata-only `ALTER TABLE … ADD COLUMN` on one small table. Confirm `migrate status` is up to date.
3. **Deploy the code** (merge to `main`; Vercel runs `next build`).
4. **Verify, read-only:** sign in; Workload Analysis loads for any person; `GET /api/performance/workload-analysis?year=<y>&person=<id>`
   includes `formVersion` and `unlinkedSignatories`; function logs show no `P2022` or `P2024` for an hour; Settings renders for an admin and
   `GET /api/settings/config` returns one key for a manager; production logs contain no `[rateLimit] Upstash Redis is not configured`.
5. Then "Link existing signatories" above.

## Rollback

The migration is additive and nullable, so **rolling back means rolling back the code only**.

1. **Revert the deployment** (Vercel: promote the previous deployment, or revert the merge). Leave the columns in place; the previous
   release ignores them.
2. **What you lose while rolled back:** name-based signing returns (type your own name, then sign), the acknowledged-signatory rule,
   the empty-roster rule (scope-less accounts see everyone again with an empty roster), and the QA and settings hardening.
   Prefer a forward fix unless the defect is worse than that.
3. **Data stays valid.** Acknowledgements are untouched; the extra `byUserId` and `contentVersion` inside them are dropped the next time
   the old code rewrites that person's acks. A saved `performance.unrestricted_when_roster_empty` row is ignored. Audit rows stay.
4. **Rolling forward again after a period on the old code:** the old code lets names change without touching the links, so a link can
   point at someone no longer named. Before the second deploy, unlink everything saved during the rollback window (unlinked is
   admin-only, ticks stay), then link again as above:

   ```sql
   -- operator; <rollback_start> is the time the old code went live
   UPDATE workload_analysis_profiles
      SET creator_user_id = NULL, verifier_user_id = NULL, approver_user_id = NULL
    WHERE updated_at >= '<rollback_start>';
   ```
5. **Dropping the columns** is not part of a rollback: it is destructive (the links are lost, though an admin save recreates them) and
   the code needing them must be gone first. Do it only to abandon the feature, as a new migration, never by editing this one.
6. There is no down step in `prisma migrate`. Restore the snapshot only if the table itself is damaged.

## Procedure: the Supabase pooler on staging (NOT RUN)

Goal: prove that interactive transactions and `pg_advisory_xact_lock` behave through the **same pooled connection string the app uses**.
Use staging only. Never production.

```bash
# 1. staging already migrated (direct URL):
DIRECT_URL='<staging direct url>' npx prisma migrate status

# 2. the tests, through the pooler. POOLER_CHECK_ALLOW_HOST must be exactly the host of the pooled URL:
DATABASE_URL='<staging pooled url, exactly as the app uses it, incl. pgbouncer=true and connection_limit>' \
DIRECT_URL='<staging direct url>' \
POOLER_CHECK_ALLOW_HOST='<host of the pooled url>' \
SESSION_SECRET=placeholder RACE_ITER=50 npm run test:db

# 3. leftovers (expect 0, 0, 0):
SELECT (SELECT count(*) FROM users WHERE email LIKE '%@pooler-check.invalid'),
       (SELECT count(*) FROM jira_users WHERE email LIKE '%@pooler-check.invalid'),
       (SELECT count(*) FROM audit_logs WHERE user_id IN (SELECT id FROM users WHERE email LIKE '%@pooler-check.invalid'));
```

It creates only records tagged with a per-run id and `@pooler-check.invalid` addresses, and deletes them in `afterAll`. If a run is
killed, remove them: `DELETE FROM audit_logs WHERE user_id IN (SELECT id FROM users WHERE email LIKE '%@pooler-check.invalid');
DELETE FROM jira_users WHERE email LIKE '%@pooler-check.invalid'; DELETE FROM users WHERE email LIKE '%@pooler-check.invalid';`

**Acceptance:** `Tests 12 passed`; no `P2024` (pool timeout), `P2028` (transaction timeout) or "prepared statement" errors; the lock tests show
the second section waiting for the first and a different person not waiting; the leftovers query returns 0. If any fail, do not deploy:
the likely causes are a pooler in **session** mode or a missing `pgbouncer=true`, a `connection_limit` too small for the lock waiters
(each waiter holds a pooled connection; acquire timeout 10 s, transaction timeout 30 s), or a pooler that does not support
transaction-scoped advisory locks.

## Procedure: Upstash and shared rate limits (NOT RUN)

Without Upstash, the sign-in limit (5 per email, 20 per IP, per 15 minutes) and the in-progress limit (60 per minute) count **per server
instance**, so on Vercel the real ceiling is a multiple of the configured one; the 3-concurrent cap is per instance either way. If
Redis is configured but fails, each instance falls back to memory and logs `[rateLimit] Redis failed: this instance is counting in
memory only…` on every failing call.

```bash
# 1. names only, never values:
vercel env ls production | grep -E 'UPSTASH_REDIS_REST_(URL|TOKEN)|KV_REST_API_(URL|TOKEN)'   # expect both of a pair

# 2. a real round trip with the deployment's variables, without printing them (delete the file afterwards):
vercel env pull .env.verify --environment=production
set -a; . ./.env.verify; set +a
npx tsx scripts/release/check-rate-limit.ts config        # expect PASS, PASS
npx tsx scripts/release/check-rate-limit.ts processes     # expect PASS: shared
rm .env.verify

# 3. against the deployed URL, six wrong sign-ins for a made-up email, five runs (a fresh email each run):
for i in 1 2 3 4 5; do npx tsx scripts/release/check-rate-limit.ts instances \
  --a https://<deployment> --b https://<deployment> --confirm <deployment host>,<deployment host>; done
```

`instances` sends six sign-in attempts with a made-up email and a wrong password; it leaves counters for that email and for your IP that
expire within 15 minutes. **Acceptance:** `config` and `processes` PASS; `instances` PASS in 5 of 5 runs (with per-instance counting
the sixth attempt is refused only when every attempt happens to land on one instance, so repeated passes are the evidence); the Upstash
dashboard's command count moved; production logs show neither `Upstash Redis is not configured` nor `Redis failed`.
With a local stand-in (Upstash-compatible REST proxy in front of Redis) and two real instances this passed, and without Redis it
correctly reported "NOT shared" and logged the warning, which is what to expect on a deployment that is missing the variables.

## Production configuration checks (names and shapes only; never paste values)

| Check | Why | How |
|---|---|---|
| Upstash variables (a pair of `UPSTASH_REDIS_REST_*` or `KV_REST_API_*`) | shared limits (above) | `vercel env ls` names; procedure above |
| `SESSION_SECRET` is long (32+ random bytes) and not a dev value | signs every session; read at the edge by the proxy | `vercel env pull`, `awk -F= '/^SESSION_SECRET=/{print length($2)-2}' file`, delete the file |
| `SETTINGS_ENCRYPTION_KEY` set, and the same value tokens were saved with | tokens cannot be saved or read without it | name present; Settings shows tokens as saved |
| `CRON_SECRET` set | `/api/cron/sync` answers 401 without it, so no scheduled sync or digest runs | name present; the next cron run returns 200 in the logs |
| `ALLOW_WEB_MIGRATE` is not `true` unless deliberately running a web sync | enables the admin sync/backfill endpoints | name absent or not `true` |
| `DATABASE_URL` is the pooled URL with `pgbouncer=true` and a `connection_limit`; `DIRECT_URL` only for migrations | the save path now holds one connection for its whole transaction | value shape (host, port, parameters), not credentials |
| Roster not empty, or `performance.full_access_pool` deliberately `all`, or the new setting deliberately on | what scope-less accounts see (blocker 4) | Settings → Team roster / General |
| No seeded passwords | README documents `password123` | `npm run perf:flag-seeded-passwords` without `--apply` reports them (read-only; operator, production URL) |
| At least two active admins | the users API refuses removing the last one, but a locked-out sole admin has no web recovery | Settings → User access |
| `APP_TIMEZONE`, `GITHUB_OAUTH_*` (only in `oauth` mode) | existing requirements in `.env.example` | names present |

## Not verified

- Anything against production, staging or Supabase's own pooler (Supavisor); PgBouncer was only a stand-in with the same transaction mode.
- The real Upstash service; the local proxy implements the same REST protocol.
- GitHub Actions itself.
- Behavior with many simultaneous saves of one person beyond the 200-race test: waiting requests each hold a pooled connection until the
  lock is free (10 s to acquire, 30 s in the transaction). Watch for `P2024` in the first days.
