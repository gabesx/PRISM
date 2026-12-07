# Egress Optimization Plan

Measured against the live production DB (Supabase) on 2026-08-19. Total dataset
is **46 MB**; measured egress was **~4.8 GB/week** — the app is re-reading the
full dataset roughly 100x more than its actual size implies it should need to.

All numbers below were measured directly (read-only queries against
production), not estimated. Scripts used for measurement are not checked in;
re-run similar `$queryRaw` checks against `pg_class`/`pg_stat_user_tables` and
`pg_column_size()` to reproduce.

## Summary of root causes, ranked by impact

| # | Cause | Measured cost | Fix effort |
|---|---|---|---|
| 1 | Backfill reads the entire history + issues tables on every run | 61.4 MB/run × 13 runs/week ≈ **800 MB/week** | Low — scope query to changed keys |
| 2 | History retention is disabled (`0` days) | Table grows unbounded (49.6k rows now, was ~26k a week ago), so cause #1 gets *more* expensive every day | Trivial — one setting |
| 3 | Two hot endpoints (`dashboard`, `events`) have no cache | ~5 MB per request, every request | Low — wrap in existing `cached()` |
| 4 | Drill-downs re-fetch the whole window and filter in Node | ~5 MB per click (SCM events) / 2–10 MB per click (person/quality drill-downs) | Low–Medium — push filter into the query |
| 5 | Cache defeated by global version bumps + per-actor cache keys | Every backfill invalidates cache for all 30 users; each user rebuilds an identical team payload separately | Medium — skip bump on no-op backfills, drop scope from cache key |
| 6 | Sync ran 44x in one week instead of ~7 (daily) | Extra fingerprint reads (whole rows, no `select`) on every run | Low — this may already be fixed by `syncSchedule.ts`'s daily-cron design; verify the 30-min gate isn't still active somewhere (e.g. local dev pointed at prod) |

---

## Fix 1 — Scope the backfill reads to changed issues only

**File:** [src/lib/backfill.ts:266](src/lib/backfill.ts:266)

```ts
const [statusRows, rows, existingIssues] = await Promise.all([
  prisma.jiraStatus.findMany({ ... }),
  prisma.jiraTableHistory.findMany({ orderBy: { syncedAt: "asc" } }), // ← whole table, 43 MB
  prisma.jiraIssue.findMany(),                                        // ← whole table, 18.4 MB
]);
```

Measured: **43.0 MB** (49,604 rows) + **18.4 MB** (27,806 rows) = **61.4 MB**,
11–17 seconds, to write ~260–570 changed rows per run (per the audit log:
`issuesProcessed: 18900, issuesWritten: 260`).

**Fix:** the sync already knows which issue keys it just touched
(`ingestIssues` in [sync.ts](src/lib/performance/sync.ts) has the list of
`issues` it fetched from Jira). Thread those keys into
`runBackfillFromHistory` and:
- Fetch only `jiraTableHistory` rows for those keys (mirror the
  latest-per-key SQL pattern already used in
  [issues.ts:363](src/lib/performance/issues.ts:363)), instead of the full
  `orderBy: syncedAt` scan.
- Fetch only the matching `jiraIssue` rows (`where: { issueKey: { in: keys } }`),
  instead of `findMany()` with no filter.
- Keep the current full-table behavior **only** for the explicit `--reset`
  path ([backfill.ts:256](src/lib/backfill.ts:256), `opts.reset`), which
  legitimately needs to see everything to find orphans.

**Expected effect:** routine backfill egress drops from ~61 MB/run to well
under 1 MB/run. At 13 runs/week that's **~800 MB/week saved**, growing over
time as fix #2 also caps the table size this scales against.

---

## Fix 2 — Enable history retention pruning

**File:** [src/lib/performance/sync.ts:167](src/lib/performance/sync.ts:167)

```ts
async function pruneHistory(): Promise<number> {
  const retentionDays = Number(await getSetting("performance.history_retention_days")) || 0;
  if (retentionDays <= 0) return 0;   // ← currently always true; setting is "0"
  ...
  DELETE FROM jira_table_history
  WHERE synced_at < cutoff
    AND id NOT IN (SELECT MAX(id) FROM jira_table_history GROUP BY issuekey)
}
```

Measured: `jira_table_history` has **49,604 rows** for only **27,806 distinct
issue keys** — every superseded snapshot ever synced is still present,
because pruning has been a no-op since `performance.history_retention_days`
is set to `"0"`.

**Fix:** set `performance.history_retention_days` to **30** in Settings (no
code change, no deploy). This only ever deletes *superseded* snapshots
(the current/latest snapshot per issue is always protected by the
`NOT IN (SELECT MAX(id) ...)` clause), so no issue ever loses its live state.

**Caveat:** this is not instant. Snapshots created inside the retention
window aren't pruned yet — e.g. the Aug 16 full resync added 23,953
snapshots in one day; those won't be swept until they age past 30 days.
The table converges toward ~28k rows (≈ distinct issue count + one month of
churn) over the following month, not immediately.

**Also check first:** confirm no trends/reporting view needs history older
than 30 days before setting this (audit trails, long-range historical status
charts). If something does, use 60–90 days instead — proportionally larger
table, same mechanism.

**Expected effect:** without this, fix #1's already-small per-run cost still
grows without bound forever, since the table it reads (even scoped) keeps
extending its high-water mark. This fix caps the table size, converting an
unbounded growth trend into a flat one.

---

## Fix 3 — Cache the `dashboard` and `events` routes

**Files:**
[src/app/api/performance/dashboard/route.ts](src/app/api/performance/dashboard/route.ts),
[src/app/api/performance/events/route.ts](src/app/api/performance/events/route.ts)

Every other data route in the app (`/api/performance`, `/leaderboard`,
`/trends`, `/workload`, `/export`, `/people/[id]`, `/users/[id]/performance`)
wraps its expensive build in the existing `cached()` helper
([cache.ts](src/lib/performance/cache.ts) — read-through, Redis-backed with
an in-memory L1, already wired to `performance.cache_minutes_team`). These
two routes don't:

```ts
// dashboard/route.ts — no cached() wrapper
const payload = await loadScmDashboard({ ... });   // 5.1 MB measured, every call

// events/route.ts — no cached() wrapper
const [actorCtx, rawRows, allRoster, commits, lastSync, lastActivity] =
  await Promise.all([ ... prisma.scmActivity.findMany({ ... }) ... ]); // ~5 MB measured, every call
```

**Fix:** wrap both builds in `cached(logicalKey, cfg.cacheMinutesTeam, refresh, async () => { ... })`,
following the exact pattern already used in
[api/performance/route.ts:98](src/app/api/performance/route.ts:98) or
[api/performance/leaderboard/route.ts:45](src/app/api/performance/leaderboard/route.ts:45).
Cache key should include the date range + division/person filter, same shape
as the SCM dashboard's existing query parameters.

**Expected effect:** at `cacheMinutesTeam = 240` (4 hours), repeat views
inside that window become a cache hit (KB, not MB) instead of a fresh 5 MB
Postgres read. For 30 users viewing the dashboard multiple times a day, this
is likely the single largest remaining lever after fixes 1–2.

---

## Fix 4 — Push drill-down filters into the query

**Files:**
[src/components/performance/EventsView.tsx:199](src/components/performance/EventsView.tsx:199),
[src/app/api/performance/events/route.ts](src/app/api/performance/events/route.ts),
[src/app/api/performance/quality-items/route.ts](src/app/api/performance/quality-items/route.ts),
[src/app/api/performance/reported-detail/route.ts](src/app/api/performance/reported-detail/route.ts)

Clicking a person on the Events page re-fetches
`/api/performance/events?login=…`, but the route ignores `login` when
building its Postgres query — it pulls the same capped 12,000-row window
(measured **5.1 MB**) again and filters to one person in Node. Same shape in
`quality-items` and `reported-detail`, which call the uncached `loadIssues`
(2.25–10 MB depending on window) per click, just to show one person's items.

**Fix:** add a `login`/`personId` predicate to the SQL/Prisma `where` clause
in each of these routes so a drill-down reads only that person's rows,
instead of the whole team's window.

**Expected effect:** each drill-down click drops from several MB to
low-KB. With 30 users clicking through rows regularly, this compounds fast —
worth doing even though each individual fix here is small.

---

## Fix 5 — Stop the cache from defeating itself

**Files:**
[src/lib/backfill.ts:375](src/lib/backfill.ts:375) (via `bumpCacheVersion`),
[src/app/api/performance/route.ts:97](src/app/api/performance/route.ts:97)

Two compounding issues:

1. **Every backfill bumps `performance.cache_version` globally**, even when
   it wrote zero rows. Measured: cache_version went **291 → 317** in one
   week — 26 full cache invalidations, each forcing every route to rebuild
   from Postgres on the next request regardless of whether anything
   actually changed.
2. **The team cache key embeds the actor's visible-ID scope**:
   ```ts
   const scopeKey = visibleIds === null ? "all" : visibleIds.slice().sort(...).join(",");
   const logicalKey = `performance:team_filtered_rows_v2:${scopeKey}:...`;
   ```
   For 30 users with different visibility scopes, this means up to 30
   separate cache entries for what's largely the same underlying team data,
   each rebuilt independently on a cache miss.

**Fix:**
- In `ingestIssues` ([sync.ts](src/lib/performance/sync.ts)), only call
  `bumpCacheVersion()` when `rows.length > 0` (i.e., something was actually
  written) — mirroring the existing guard that already skips
  `runBackfillFromHistory` entirely when nothing changed.
- Build the unscoped team payload once per cache key, and apply the
  actor's visibility filter *after* the cache read (the route already does
  a post-filter/permission strip later in the same function for
  `ADMIN_ONLY_ROW_KEYS` — the same shape can absorb the visibility scoping).

**Expected effect:** removes both the false-invalidation churn and the
30x duplication of substantially-the-same payload.

---

## Fix 6 — Verify sync cadence matches the intended design

**File:** [src/lib/performance/syncSchedule.ts](src/lib/performance/syncSchedule.ts)

The codebase already has a documented single-source-of-truth for sync
cadence (`syncCadence()`), explicitly built to prevent drift between
`vercel.json`'s daily cron, the Settings default, and the local ticker. But
the audit log shows syncs firing every ~30–45 minutes on some days this
week (`updated >= -46m` scopes), not daily.

**Action (verify, not necessarily code change):** confirm
`performance.auto_sync_interval_minutes` is set to `1440` in the production
Settings (it reads as `1440` as of this writing) and check whether a local
dev environment or another process was pointed at the production
`DATABASE_URL` during the high-frequency period (e.g. `npm run dev` locally
with production creds in `.env` runs the in-process ticker at
`LOCAL_TICK_MINUTES = 1`, independent of the Vercel cron gate). If so, this
resolves itself without a code change; if not, the throttle in
`runScheduledSyncIfDue` needs a second look.

---

## Rollout order

1. **Fix 2** (retention setting) — zero risk, zero deploy, do it now.
2. **Fix 1** (scope backfill reads) — biggest single win, needs care +
   tests since it changes what the backfill/reset paths read.
3. **Fix 3** (cache dashboard/events) — low risk, copies an existing
   pattern already proven elsewhere in the codebase.
4. **Fix 4** (drill-down filters) — low risk, independent per-route changes.
5. **Fix 5** (cache-key/version churn) — do after 1–4 land, since it changes
   shared cache-key shape and is easiest to verify once the other noise
   is gone.
6. **Fix 6** — verification only; do in parallel with any of the above.

## Expected combined effect

Fixes 1+2 alone remove the largest, clearly-quantified chunk (~800 MB/week
from backfill, plus removing its unbounded growth trend). Fixes 3+4 address
the read-path cost that scales with your 30 users' actual usage — currently
uncached and unfiltered, so it's the part most likely to keep growing as
usage grows. Fix 5 makes the existing cache infrastructure actually work as
designed. Taken together, this should bring total egress from ~4.8 GB/week
down to a small fraction of that — plausibly under 1 GB/week — without any
infrastructure or hosting changes.
