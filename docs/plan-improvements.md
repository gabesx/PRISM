# Improvement backlog — from the 2026-08-17 project scan

> **Superseded deployment notes (2026-12-03).** Production moved from Vercel + hosted Supabase to the self-hosted Docker stack on 2026-10-28. Any Vercel or Supabase step below (deploy via Vercel, `vercel env`, Vercel cron, Supabase pooler) is historical. For current procedures see `docs/ops/runbook.md`.

Source: `~/.cursor/projects/Users-emile-Allofresh-performance/canvases/project-improvement-scan.canvas.tsx`
(a Cursor canvas, not in git). Each item was re-verified against the code before being written down.

**Status as of 2026-08-17 evening** (`main` @ `d01c12a`); **cross-link / range-alignment /
digest-cron items closed 2026-08-24.** Rechecked with operator notes: seeded-password
flagging is a no-op once applied; the two personal URLs are different jobs, now
cross-linked and on the same default range. Weekly digest Settings (Google Chat) are in
General; `GET /api/cron/sync` sends it.

Ordered by leverage: what changes the numbers, then who can see them, then what stops both from regressing.

| Step | Item | Status |
| --- | --- | --- |
| 1 | SCM Dashboard / Events row visibility | **done** |
| 2 | Date scope = PRD §6.12 | **done** |
| 3 | Test floor + `loadActorContext` on API routes | **done** |
| 4 | Session version, login throttle, secrets at rest | **done** |
| 5 | Cron / Settings / README = daily | **done** |
| 6 | GitLab removal, motion, README Events | **done** |
| 6b | `expectedPoints` vs PRD §7 | **done** — spec now matches code |
| 7 | People page one BFF instead of seven fetches | **done** (`dfc2e38`) |
| 8 | Login `next=` open redirect | **done** (`446ce07`) |
| 9 | Actor bootstrap, reporter column, `parseYmdRange`, SCM `truncated`, OAuth env docs | **done** (PRs #43–#45) |
| — | Seeded `password123` accounts | **parked — owner will rotate; flag-only is not enough** |
| — | Personal-page default range + cross-link (semester vs last 7 days) | **done 2026-08-24** — both pages default to `defaultStartDate` and cross-link, carrying the range |
| — | Weekly leadership digest (Jakarta weekday + hour, Google Chat room) | **done 2026-08-24** — `GET /api/cron/sync` sends via `runScheduledDigestIfDue` (spec 2026-08-17) |
| — | `done_status_reference_ids` / Waiting for deployment (`10049`) | **closed — intended** |

---

## Step 1 — SCM/Events row visibility · **done 2026-08-17**

Dashboard and Events were the only two performance reads that never resolved a §2.4
scope, so any actor who could reach the page saw org-wide GitHub activity. The gate is
`scmScope.ts`, applied in both routes.

- `loadActorContext()` (`src/lib/performance/actor.ts`) — the five-step bootstrap that
  had been copy-pasted into 14 routes. **New read paths must start here.**
- `scmScopeFor()` / `authorInScope()` (`src/lib/performance/scmScope.ts`) — translates a
  jira-user scope onto roster-keyed SCM surfaces. Fails closed: unmatched roster members
  and unmapped authors drop out for a restricted actor.
- `RosterContext.memberIdOf` — jira_user id → roster member id, the missing link.
- Covered by `scmScope.test.ts` + a `buildScmDashboardPayload` scope block. Both fail if
  the gate is neutered (verified by mutation).

API routes were migrated in step 3. The leftover copies (`trendsScope.ts` resolve plus
the two person pages) moved onto `loadActorContext` in `df6de16`. `trendsScope.ts` is
now only `parseDivisions`.

## Step 2 — Date scope · **done 2026-08-17**

**Decision: follow PRD §6.12.** `created_date` when present, else updated/resolved.

`inDateScope` had been ORing all three dates, so any issue merely *touched* during a
period counted toward it. `userDetail.ts:21` already rendered the PRD rule as its label,
so the UI described a rule the code did not implement; the label is now true.

- `inDateScope` (`src/lib/performance/issues.ts`) implements the §6.12 block verbatim,
  including the open-ended right edge when `end` is null.
- `issues.test.ts` rewritten — it previously asserted the OR behavior directly.
- Fetch paths deliberately left wider: the history SQL and the live JQL both prefilter on
  the OR of all three dates, so they stay a strict superset and `inDateScope` is the one
  authoritative filter. The `fetchLiveIssues` comment claiming the OR *was* §6.12 (the
  same misreading) is corrected.

### Measured impact — issues in scope, latest snapshot per key (27,806 rows)

| Window | Before | After | Drop |
| --- | ---: | ---: | ---: |
| 2026-01-01 → 2026-06-30 | 11,545 | 9,294 | **19.5%** |
| 2026-07-01 → 2026-08-17 | 4,150 | 2,719 | **34.5%** |
| Last 30d | 3,106 | 1,732 | **44.2%** |

Shorter windows drop hardest — the narrower the period, the more of the old count came
from old issues merely touched inside it. **Tell leadership before this deploys:** every
throughput-derived number falls, and last-30-day views nearly halve. Nothing is broken;
the previous numbers were counting the wrong issues.

Also worth knowing: **0 rows currently have a null `created_date`**, so §6.12's
updated/resolved fallback never fires on today's data. It is implemented for correctness,
but every issue in practice takes the created branch.

## Step 3 — Test floor · **done 2026-08-17**

Started at 109 tests across 14 files; the suite has grown with later steps (27 test files
as of step 8).

- **Route harness** (`src/test/harness.ts`) — cookie jar + prisma double. The prisma mock
  throws on any unregistered `model.method`, so a route reaching for a table the test did
  not anticipate fails loudly instead of quietly returning an empty page.
- **Visibility matrix** (`visibility.test.ts`) — the full §13.4 grid: null scope under
  both pools, empty scope, division-only, tribe-only, explicit-ids, union, and malformed
  JSON. Pins `null` (unrestricted) apart from `[]` (sees nobody).
- **`buildTeamRows` + score** (`buildTeamRows.test.ts`) — §6.2 attribution including
  QA tester credit and per-user dedup, §6.4 exclusions, both §6.9 score branches, the
  task/point buckets, carry-over, velocity.
- **Login / session** (`auth.test.ts`) — role defaults, cookie round trip, forged /
  expired / foreign-secret tokens, inactive-user lookup.
- **Route tests** — dashboard, events, login, then the People BFF (step 7). Other read
  routes still have no route-level test; dropping `loadActorContext` on those would stay green.
- **API routes migrated onto `loadActorContext`** — the bootstrap now has one definition
  for those paths. Exceptions: `trendsScope.ts` and the two person pages (see step 1).

Two PRD §3.0 divergences were found and pinned by test rather than fixed, since changing
them is an API change: the SCM dashboard defaults `start_date` instead of requiring it,
and echoes ISO timestamps where every other route echoes `Y-m-d`.

## Step 4 — Auth and secrets · **done 2026-08-17**

Requires a migration and one new env var — see Deploy below.

**Session invalidation.** `users.session_version` is stamped into the JWT and re-checked in
`getCurrentUser`, so a password change or admin reset invalidates every cookie minted
before it. Change-password re-mints the caller's own cookie so they are not signed out of
their own device. Tokens predating the feature carry no `sv` claim and read as version 0 —
the column default — so the rollout does not log the org out.

**Login throttling** (`src/lib/rateLimit.ts`). Fixed-window counters, 5/15min per email and
20/15min per IP, counted only on failure and cleared on success. Redis when configured,
per-process memory otherwise, mirroring the cache module. The check runs *before* the user
lookup so a locked-out key never reaches bcrypt, which would otherwise be a DoS lever.
Fixed-window means ~2× the limit is reachable across a boundary; accepted for a
one-round-trip counter, since it still turns unlimited guessing into a handful of tries.

**Forced password change.** `users.must_change_password`, set by the seed, on admin user
creation, and on admin reset; cleared when the user sets their own. Enforced in
`src/proxy.ts` via an `mcp` claim, since the edge proxy has no database — the claim is
signed, and change-password re-mints the cookie, so it cannot go stale in the unsafe
direction.

**Secrets encrypted at rest** (`src/lib/secretBox.ts`). AES-256-GCM from `node:crypto`, no
dependency, keyed by `SETTINGS_ENCRYPTION_KEY`. Applied transparently in `setSetting` /
`loadSettings`. Stored values are self-describing (`enc:v1:…`), which makes the migration
lazy: plaintext rows keep working and `npm run perf:encrypt-secrets` converts them
whenever convenient. A value that fails to decrypt degrades to `""` (reads as a disabled
integration) rather than handing a corrupt token to Jira. Saving a token with no key
configured now 503s instead of silently writing plaintext.

**OAuth errors.** The callback no longer reflects provider text or exception messages into
redirect URLs (browser history, referers, access logs). Fixed codes — `provider_error`,
`state_mismatch`, `exchange_failed` — with detail logged server-side. Nothing in the UI
read the old `reason` values.

### Deploy notes

1. `npm run db:migrate` — adds `session_version` and `must_change_password`.
   **Applied to the shared database on 2026-08-17.**
2. Set `SETTINGS_ENCRYPTION_KEY` (16+ chars). **Required before any token can be saved**;
   existing tokens keep working until then. Local and Vercel must use the *same* value —
   they read the same Supabase instance, and a mismatch reads tokens as "not configured".
3. `npm run perf:encrypt-secrets` to convert the existing plaintext rows.
4. `npm run perf:flag-seeded-passwords` (dry run), then `-- --apply`.
   **Ran: all 11 accounts flagged.** `--apply` is now a no-op. See Parked.

### Correction — the migration did not flag existing accounts

An earlier version of this note claimed seeded accounts would be forced through a password
change on deploy. That was wrong. A schema default only applies to new rows, so every
pre-existing account kept `must_change_password = false` — the accounts most worth flagging
were exactly the ones left alone. The forced change only fires for newly seeded accounts,
admin-created users, and admin resets.

A scan of the shared database on 2026-08-17 found **11 of 17 accounts still using
`password123`**, including one supervisor and nine named `@allofresh.id` users.
`scripts/performance/flag-seeded-passwords.ts` identifies them by bcrypt-comparing the
seeded password (not by guessing from the email), and with `--apply` sets
`must_change_password` and bumps `session_version` — a publicly-known password means any
live session on that account is untrusted. Read-only without `--apply`.

## Step 5 — Cron alignment · **done 2026-08-17**

There were four stories, not three: `vercel.json` said daily, Settings said 30 min, the
in-process ticker said 1 min, and the README claimed the cron ran every 30 min.

**The one story.** `auto_sync_interval_minutes` was never a trigger — it is a *gate* (a
minimum spacing between syncs). The trigger is Vercel Cron in production, the in-process
ticker locally. A trigger is a floor; effective cadence is the slower of the two. Nothing
about that model changed — it just could not be true while the trigger fired daily and the
gate asked for 30 minutes.

- `src/lib/performance/syncSchedule.ts` is now the single source of truth: `CRON_SCHEDULE`,
  `CRON_TICK_MINUTES`, `LOCAL_TICK_MINUTES`, and `syncCadence()`.
- `vercel.json` fires daily at 01:00 and the shipped Settings default is 1440, so the
  default is deliverable. (Set to `*/15` initially; reverted to daily on request — Hobby
  allows one cron run per day, and daily avoids a 96×/day increase in Jira API traffic.)
- `scheduler.ts` derives its tick from `LOCAL_TICK_MINUTES` rather than a literal.
- **`syncSchedule.test.ts` reads `vercel.json` and asserts it matches the constants**, and
  that the shipped Settings default is deliverable by the trigger. This is the actual fix —
  drift is now a failing test, not a surprise in production.
- Settings card shows the *effective* cadence, ambers when the configured gate is finer
  than the trigger can deliver, and explains both numbers on hover.
- README corrected; the field hint now says the trigger is a floor.

### Cadence: daily, and why

Daily works on every Vercel plan (Hobby allows one cron run per day; sub-daily is silently
unusable there) and keeps Jira API traffic where it was. **No load change from today.**

What changed is that the three sources now agree and the UI is honest: previously Settings
promised 30 minutes and delivered daily with no hint. To sync more often — requires Pro —
change `CRON_SCHEDULE`, `CRON_TICK_MINUTES` and `vercel.json` together, then lower the
Settings interval; `syncSchedule.test.ts` enforces that they stay consistent, including
that the shipped default is deliverable by the trigger.

## Step 6 — Cleanup · **done 2026-08-17**

**GitLab removed — 420 deletions**, matching the scan's estimate. A `provider` groupBy over
`scm_activities` found 16,561 GitHub rows and **zero GitLab**: the integration never
produced a single row. Gone: `lib/scm/gitlab.ts`, the settings test route, the sync-route
branch, four settings keys (incl. one `SECRET_SETTING_KEYS` entry), the Settings form
fields and test button. No migration needed — `provider` is a plain string column and
GitLab appeared only in comments. Stale `gitlab.*` rows in the settings table are inert:
nothing reads them and the config route only accepts keys in `SETTING_DEFAULTS`.
README surfaces line still says "Jira/GitHub/GitLab" — leftover copy.

**Motion — three of four fixed, one was not a bug.**

- `AnimatedNumber`: the rAF loop is now cancelled on cleanup, tweens from the *in-flight*
  displayed value rather than the previous target, and runs 250ms instead of 450ms.
  Reduced-motion snaps in one frame instead of feeding `duration: 0` through the easing
  math — which divided by zero and rendered a NaN frame first. setState stays inside the
  rAF callback (a lint rule enforces this).
- Bars: `transition-[width]` → `scaleX` + `origin-left` in `AnalyticsPanels` and
  `LeaderboardView`. **`ReviewHealthCard` deliberately still uses width** — it is a
  *segmented* bar (two flex children summing to 100%), where scaleX changes paint but not
  layout, so the second segment would sit in the wrong place. Converting it needs absolute
  positioning; not worth the visual risk for two divs.
- `prefers-reduced-motion`: the block zeroed `transition-duration` on everything, killing
  the colour/opacity fades its own comment promised to keep. Now restricts
  `transition-property` instead, so movement drops and colour/opacity survive at their
  declared durations.
- **Hover lift on touch was not a bug here.** Tailwind v4 already wraps `hover:` in
  `@media (hover: hover)` — verified in the compiled CSS
  (`@media (hover:hover){.hover\:-translate-y-0\.5:hover{…}}`). It cannot stick after a
  tap. No change made.

**README drift fixed.** Events was described as "a nav stub" and "still a placeholder" in
two places; it is a shipped page + view + lib with route tests. Both claims replaced with
a real description. Workload was already documented correctly.

### `expectedPoints` vs PRD §7 · **done 2026-08-17** (spec follows code)

Earlier this note treated 10 SP/working-day as a mismatch with PRD §7 (1 then 5 SP/day
with a 2026-01-01 cutoff). **The PRD was rewritten to match the shipped formula:**
`expected_sp_per_week` (default 50) × workingDays / 5, no cutoff. It feeds utilization
and Workload only; `score` / `completion_rate` / `kpi_state` are independent of it.

## Step 7 — People page one BFF · **done 2026-08-17** (`dfc2e38`)

The page used to fan out to seven fetches on load. Four of them (user-detail,
person-quality, quality-items, person-activity) each ran a full `loadIssues` over the
same window, and two downloaded the whole team's trends so the browser could `.find` a
single row. Every one of the seven also re-ran `loadActorContext`.

- `/api/performance/people/[id]` (`personPage.ts`) loads issues once over
  `[prevWindow.start, end]` and narrows with `inDateScope`.
- Trends are filtered to this person server-side. That also fixes a latent bug: both
  trend builders cut off at the top 100, so anyone below that line got **no rhythm cards**.
  A person with zero current-window Jira total but prior-window activity now gets a real
  "vs prior" Closed delta instead of a GitHub-only one.
- `status_log` and unused SCM dashboard slices no longer cross the wire.
- The client uses an `AbortController`, so a slow earlier range cannot land on a newer one.
- `person-quality` and `person-activity` deleted (this page was their only caller).
  `quality-items`, `trends/*`, and dashboard stay for the team views.
- Dashboard read path extracted to `scmDashboardQuery.ts` so the BFF can call it in-process.
- Covered by `people/[id]/route.test.ts`. `reported-detail` remains a lazy eighth fetch
  when the Bug & Defects modal opens — that is fine.

**Not this commit (and not a merge):** the two URLs stay. Classic Page B is the full
Jira issue list; People is the manager mix. At the time, the remaining 1:1 problem was
that People defaulted to last 7 days while Page B used the semester — closed 2026-08-24,
see "Still open" below (no longer open).

## Step 8 — Login `next=` · **done 2026-08-17** (`446ce07`)

`next.startsWith("/")` admitted `//evil.com` (protocol-relative) and `/\evil.com` (URL
parser normalizes backslashes). A phishing link to our own login could then navigate
off-origin after sign-in.

`safeRedirectPath` (`src/lib/safeRedirect.ts`) resolves the value against our origin and
keeps it only if it stays there. The proxy only ever sets a bare pathname, so nothing
legitimate is lost. Tests in `safeRedirect.test.ts`.

---

## Parked — seeded passwords · owner will write a rotation script

Do not treat `perf:flag-seeded-passwords --apply` as remaining work. Rechecked 2026-08-17:

- All 11 accounts **are flagged** (`must_change_password = true`).
- `--apply` is a **no-op** (`toFlag.length === 0` → "All already flagged — nothing to do.").
- Flagging does **not** rotate the hash. `password123` still authenticates; login succeeds
  and the JWT carries `mcp: true` so the proxy should bounce the *session* to
  `/settings/account`. That is not the same as the password being dead. Anyone who can
  POST `/api/auth/login` with the seeded secret still gets a valid cookie.
- The login page also ignores `must_change_password` in the JSON and `router.push`es
  `next` (usually `/performance`); the proxy is what has to catch `mcp`. A rotation
  script that rewrites `passwordHash` (and bumps `sessionVersion`) is the actual fix.

Out of scope for this backlog — owner will write that script.

---

## Still open

~~**Product — keep both personal pages; align the window**~~ **Closed 2026-08-24.**
These stayed two jobs, not one URL to delete:

| URL | Job | Who lands there | Default range |
| --- | --- | --- | --- |
| `/users/{id}/performance` | PRD Page B: paginated **full Jira issue list**, utilization, status log | Team table, Leaderboard | semester (`defaultStartDate`) |
| `/performance/people/[id]` | Manager mix: rhythm, heatmap, PRs, reported bugs (BFF in `personPage.ts`) | People directory, Workload, Events, header | semester (`defaultStartDate`) |

Neither redirects onto the other and `UserDetailView` wasn't deleted. `people/[id]/page.tsx`
now uses the same `defaultStartDate(latest)` Team / Trends / Dashboard / Page B use, so the
"different numbers in a 1:1" problem (only ever the default range) is gone. Each page links
to the other, carrying `start_date`/`end_date` on the query string: People → "Full issue
list" (`/users/{id}/performance?start_date=&end_date=`); Page B → "Rhythm & quality"
(`/performance/people/{id}?…`).

~~**Product — weekly leadership digest (Jakarta clock)**~~ **Closed 2026-08-24.**

Spec `docs/superpowers/specs/2026-08-17-weekly-digest-design.md`, plan
`docs/superpowers/plans/2026-08-17-weekly-digest.md`. Settings are on General;
`runScheduledDigestIfDue` is called from `GET /api/cron/sync` alongside Jira/SCM sync, in
its own try/catch, and `last_sent_week` only advances on a confirmed webhook post.

Settings (General → Weekly digest): enable, weekday (Mon–Sun), hour 0–23
**Asia/Jakarta**, Google Chat space **incoming webhook** (encrypted, same
secret-box as Jira/GitHub tokens). Cron: **reuses**
`GET /api/cron/sync`; no second Hobby cron was added. Default Monday 08:00
WIB matches the shipped `01:00 UTC` daily tick; Settings ambers if the chosen
hour cannot be delivered by a fixed daily trigger (same honesty as auto-sync) —
the send still fires at whatever hour the trigger actually wakes up, rather than
skipping the week. Chat body (option **C**): one-line notification `text` plus
Cards V2 — completed SP vs prior week, KPI mix, red KPI names (cap 10),
over-utilized count, last-sync, button to Team Performance for that window. See
spec § Payload. One unrestricted (admin) snapshot into the room; no
per-supervisor emails in v1. Idempotent on Jakarta ISO week.

~~`done_status_reference_ids` / "Waiting for deployment" (ref `10049`)~~ **Closed
2026-08-17 — intended.** It counts as *done* in every read mode, including when the
Jira category is In Progress, because Allofresh treats work awaiting a deploy as
delivered. Rationale is now commented at `settings.ts` (canonical default),
`config.ts`, and the pinning test in `issues.test.ts` (`add1307`) so scans stop
reopening it. If the semantic ever changes, the lever is a Settings add/remove.

**Cleanup, no effect on today's numbers**

- Import cycle `issues.ts` ↔ `jira.ts` (dynamic import in `issues.ts` only hid it).
- GitHub OAuth beside PAT (`repo` scope as the org cron token). Default is PAT; env
  vars are now in `.env.example`.
- Delete unused `EngineeringSectionPage`. Collapse the two heatmaps (Mon vs Sun week start).

Closed on main after the original scan (do not re-flag): `loadActorContext` on the last
four bootstraps; star-schema `reporter`; `parseYmdRange` (dashboard still allows a
linkable no-query 28-day default, malformed dates 422); SCM `truncated` flag on
dashboard/events; OAuth env documented; README's GitLab mention on the surfaces line
(fixed 2026-08-24, along with `.env.example`'s matching comment).
