# Egress & Heavy Load Audit — 2026-08-25

Third pass in this series, after [`optimization_engress.md`](./optimization_engress.md)
(2026-08-19 baseline, 6 findings) and [`egress-audit-followup.md`](./egress-audit-followup.md)
(2026-08-24, F1–F15).

## Status as of 2026-08-25 (post-audit follow-through)

Of the findings below, these have since been implemented and merged into this
branch:

- [x] **Config** — `cache_minutes_team`/`cache_minutes_user_detail` defaults raised 15 → 240 min ([settings.ts](../src/lib/settings.ts), [config.ts](../src/lib/performance/config.ts)).
- [x] **Confluence drill-down** — `confluence-pages/route.ts` now reads the persisted `loadConfluencePersonPageList` instead of live CQL.
- [x] **Frontend fetch** — `PersonPerformanceView.tsx` date inputs gated behind draft state + an Apply button.
- [x] **Frontend fetch** — `DashboardToolbar.tsx`/`GithubDashboardView.tsx` date inputs gated the same way.
- [x] **Page-level DB read** — `people/[id]/page.tsx`'s unscoped roster `findMany` replaced with two targeted `findFirst` lookups (jiraAccountId, then name), same priority order preserved.
- [x] **Jira sync resilience — checkpointing** — `fetchLiveIssues` now supports per-page ingestion + a resumable page token; `syncJiraIssues` writes each page's persons/history rows durably and checkpoints the cursor (`performance.jira_sync_checkpoint` setting), so a failed full sync resumes instead of restarting from page 1 when retried with the same window.
- [x] **Jira sync resilience — retry/backoff** — `jiraFetch` now retries 429/5xx/network errors with jittered backoff, honoring `Retry-After`.
- [x] **GitHub sync resilience — retry/backoff** — `githubFetch`/`githubGraphqlFetch` retry the same way, treating 403 as retryable only when it carries a rate-limit signal.
- [x] **Jira sync concurrency** — cron, the local ticker, and the manual `/api/performance/sync` trigger are mutually exclusive; `JiraSyncAlreadyRunningError` surfaces cleanly instead of racing. (Originally a single-row `JiraSyncLock` mutex — migration `20260825000000_add_jira_sync_lock` — superseded below by `jira_sync_runs`.)
- [x] **Cosmetic** — stale `IN_CHUNK` "SQLite" comment in `sync.ts` corrected to Postgres.
- [x] **GitHub sync concurrency** — partial unique index on `scm_sync_runs(status) WHERE status='running'` (migration `20260825000002_scm_sync_single_running`) makes cron and the manual `/api/scm/sync` trigger mutually exclusive, reusing the existing run-tracking table.
- [x] **DB indexing** — `JiraTableHistory` gets `@@index([createdDate])` and `@@index([updatedDate, resolvedDate])` (migration `20260825000001_jira_table_history_date_indexes`), mirroring the star-schema table's existing indexes.
- [x] **GitHub roster page** — `/api/settings/github-roster` GET wrapped in `cached()` (10 min default TTL, busted immediately by the existing `bumpCacheVersion()` on link/unlink); org-member GraphQL pagination capped at 40 pages, matching the PR-fetch loop's existing cap.
- [x] **`pruneHistory()` throttled** — the full-table DELETE scan now runs at most once/day (`performance.history_last_pruned_at`), independent of sync cadence.
- [x] **Jira `SyncRun` history table** — new `jira_sync_runs` table (mirrors `ScmSyncRun`) records start/finish/status/error per sync; its partial unique index on `status='running'` also replaces the earlier `JiraSyncLock` mutex (dropped in the same migration) — same concurrency guarantee, plus real run history.
- [x] **Incremental window capped** — `runIncrementalJiraSync` falls back to a full sync once the computed window exceeds ~7 days, instead of an ever-growing relative JQL window.
- [x] **Private `Cache-Control` headers** — every GET route under `api/performance/**` now sets `private, max-age=<TTL>, stale-while-revalidate=<TTL>` on its success response, mirroring the route's own server-side cache TTL (new `privateCacheControl()` helper in `cache.ts`).
- [x] **People directory page** — `performance/people/page.tsx` now builds the roster list server-side and passes it to `PeopleTable` as a prop; the old `/api/performance/people` route (nothing else consumed it) is deleted. `PeopleTable` is now presentational — search/unmapped-filter state only, no fetch/loading/error state. Verified in-browser: page renders, search/filter works, zero client-side fetches to the old endpoint.
- [x] **GitHub manual-sync default window** — `api/scm/sync` POST defaults to the scheduler's own incremental window (`scmSyncWindow`) when no dates are given at all, instead of a flat 14 days; an explicit partial override keeps the old fixed defaults.
- [x] **GitHub REST pagination** — commits/issues/comments now paginate up to 5 pages via a shared `fetchAllRestPages()` helper instead of reading page 1 only.

**Not yet done** (still open, in priority order — see the tables below for full
detail):

- [ ] Persist Jira changelog-derived durations on sync instead of live per-issue N+1 on read (larger effort, deferred).

**Audit-only, no action needed:** F14 (history SELECT width — conflicts with
the F1 shared-cache design, left as documented tradeoff), F15 (Analytics/Speed
Insights, by design), the GraphQL `first:50` page-cap residual of F12
(reconfirmed 2026-08-25 — its own fix is conditional on per-PR review/comment
telemetry this app doesn't collect; decided to close as-is rather than build
instrumentation for a Low/marginal item).

## Headline: the prior audits mostly landed

Checked against current source, not against commit messages:

| Status | Count | IDs |
|---|---|---|
| Fully fixed | 9 / 15 | F1, F2, F3, F5 (core), F6, F7, F8, F9, F10 |
| Partially fixed | 2 / 15 | F11 (caching added, underlying N+1 to Jira untouched), F12 (unused fields trimmed, `first:50` page caps untouched) |
| Still open | 2 / 15 | F4 (`cache_minutes_team` default never raised), F13 (no `Cache-Control` anywhere) |
| Structurally harder now | 1 / 15 | F14 (fixing it would undo F1's shared-cache consolidation) |
| By design, no action | 1 / 15 | F15 (Analytics/Speed Insights) |

Full per-finding evidence (file:line) is in the appendix at the bottom of this doc.

---

## 1. Required Output — Findings Table

| Status | Priority | Area | File | Problem | Current Behavior | Impact | Recommended Optimization | Estimated Benefit |
|---|---|---|---|---|---|---|---|---|
| ✅ Fixed | High | Config | [src/lib/settings.ts:61](../src/lib/settings.ts) | `performance.cache_minutes_team`/`cache_minutes_user_detail` default is **15 min**, not the 120–240 the prior audit recommended | Team/People/Trends rebuild from Postgres up to ~96×/day per unique cache key instead of ~6× | Compounds every other DB-read fix; single highest-leverage remaining lever, zero code | Raise the setting (ops change, or change the default in code) | Up to ~10× fewer cache-miss rebuilds |
| ✅ Fixed | High | Confluence drill-down | [src/app/api/performance/confluence-pages/route.ts:51](../src/app/api/performance/confluence-pages/route.ts) | Still calls **live** `fetchConfluencePersonPageList` (live CQL), with **no `cached()` wrapper** — the one Confluence read path that never got the F5 treatment | Every click on a Created/Updated cell re-runs live paginated CQL search (up to 40×50-page budget, 45s budget) against Atlassian | Inconsistent with rest of app; popular-person clicks re-hit Atlassian repeatedly for data already persisted locally | Swap to `loadConfluencePersonPageList(...)`, same call already used in `personPage.ts:398` | Removes the last live-CQL read path; becomes a cheap Postgres query |
| ✅ Fixed | High | Frontend fetch | [PersonPerformanceView.tsx:767](../src/components/performance/PersonPerformanceView.tsx) | Date `<input>` `onChange` sets fetch-triggering state directly, no draft/apply gate | Every date-picker keystroke/nudge re-fetches `/api/performance/people/:id` | Redundant hits to the People BFF on the app's busiest detail page | Add draft state + "Apply", matching the pattern already used in `WorkloadView.tsx`, `EventsView.tsx`, `TeamDashboard.tsx`, `UserDetailView.tsx` | Cuts redundant fetches sharply; pattern to copy already exists in-repo |
| ✅ Fixed | High | Frontend fetch | [DashboardToolbar.tsx:115](../src/components/performance/dashboard/DashboardToolbar.tsx) → [GithubDashboardView.tsx:56](../src/components/performance/GithubDashboardView.tsx) | Same missing draft/apply gate on the main Dashboard's date inputs | Every date change re-fetches `/api/performance/dashboard`, the route the 08-19 audit measured at ~5 MB/call pre-cache | Directly compounds the DB-layer cost already documented | Same fix, same existing in-repo pattern to copy | Reduces call volume to the largest-payload route in the app |
| ✅ Fixed | High | Page-level DB read | [people/[id]/page.tsx:58](../src/app/(authenticated)/performance/people/[id]/page.tsx) | `prisma.squadRosterMember.findMany({select:{...}})` with **no `where`** — full roster table scan to resolve one row | Every person-profile view (linked from People/Team/Workload/Leaderboard) loads the entire roster to find one match | New finding — outside `src/lib/performance/*`, missed by both prior audits' scope | `findFirst({ where: { OR: [{jiraAccountId}, {name}] } })` | O(roster size) → O(1) on one of the most-visited routes |
| ✅ Fixed | High | Jira sync resilience | [src/lib/performance/jira.ts:278](../src/lib/performance/jira.ts), [sync.ts:281](../src/lib/performance/sync.ts) | `fetchLiveIssues` buffers all pages in memory, nothing persisted until the whole fetch completes | A full sync that fails on page 900/1000 (Jira 5xx, Vercel 300s `maxDuration`) restarts from page 1 | Full re-transfer of the whole result set on every retry of a large sync | Ingest per page/batch instead of buffering the whole run | Avoids full-cost retries on large/backfill syncs |
| ✅ Fixed | High | Jira sync resilience | [src/lib/performance/jira.ts:59](../src/lib/performance/jira.ts) (`jiraFetch`) | Zero retry/backoff anywhere in the Jira path — no 429/`Retry-After` handling (verified via grep) | One transient 5xx or rate-limit aborts the entire sync run | No resilience against Jira Cloud rate limiting; more manual re-triggers | Bounded retry + backoff around `jiraFetch`, honoring `Retry-After` | Fewer aborted syncs, smoother behavior under Jira throttling |
| ✅ Fixed | High | Jira sync concurrency | [scheduler.ts:20](../src/lib/performance/scheduler.ts), [sync/route.ts:41](../src/app/api/performance/sync/route.ts) | Only an in-process `syncInFlight` boolean guards the local ticker against itself — no DB-level lock | Vercel Cron (`/api/cron/sync`) and a manual admin trigger (`/api/performance/sync`) can run concurrently with nothing to stop them | Would double Jira API traffic and race `pruneHistory`/`bumpCacheVersion` if it ever happens | DB-backed lock: a `SyncRun` row with a unique partial index on `status='running'`, or a Postgres advisory lock | Removes a real (if currently unobserved) duplicate-traffic risk |
| ✅ Fixed | High | GitHub sync resilience | [src/lib/scm/github.ts:101](../src/lib/scm/github.ts), `:342-442` | No 429/403 rate-limit handling anywhere; only 401 has a fallback (token swap) | Rate-limit mid-crawl silently skips the repo / increments a `failed` counter, no backoff | Silent partial data during an org-wide crawl (up to ~190+ repos) instead of a controlled retry | Detect 429/secondary-rate-limit + `Retry-After`, exponential backoff | Prevents silent partial syncs |
| ✅ Fixed | High | GitHub sync concurrency | [api/cron/sync/route.ts:13](../src/app/api/cron/sync/route.ts), [api/scm/sync/route.ts:32](../src/app/api/scm/sync/route.ts) | No check for an in-flight `ScmSyncRun` before starting a new one, despite the table already existing | Cron + manual trigger can run the same full crawl concurrently | Up to 2× GitHub API calls/inbound payload for the overlapping window | Check for `status:"running"` `ScmSyncRun` before starting; skip or queue | Halves worst-case GitHub call volume on overlap |
| ✅ Fixed | Medium | DB indexing | [prisma/schema.prisma:212-247](../prisma/schema.prisma) (`JiraTableHistory`) | Only `@@index([issuekey, syncedAt])`; no index on `createdDate`/`updatedDate`/`resolvedDate`, though `issues.ts:401-421` now filters on exactly those (post the recent star-schema date-filter fix), and `sync.ts:173-177`'s retention prune does an ungrouped `synced_at` scan | Every `loadIssuesCached` miss (the single most-called read path) and every retention prune forces a sequential-ish scan on the hottest table | Increases Postgres CPU/latency on the app's core read path; doesn't add wire bytes but adds DB-side cost | Add `@@index([createdDate])`, `@@index([updatedDate, resolvedDate])` mirroring the star-schema table's existing indexes | Turns the hottest remaining read from scan to index-scan |
| ✅ Fixed | Medium | GitHub roster page | [githubRoster.ts:84-157](../src/lib/scm/githubRoster.ts), [api/settings/github-roster/route.ts:7](../src/app/api/settings/github-roster/route.ts) | Uncapped org-member GraphQL pagination (`for(;;)`, `first:100`) + full `scm_activities` distinct-commit-identity scan, rebuilt from scratch on **every GET**, zero caching | Every admin visit to the roster-mapping page re-crawls the whole org and re-scans commit history | Only hit by admins, but each hit is a full org crawl with no TTL protection | Cache the payload (5–15 min TTL); cap org-member pagination like the PR loop already does | Cuts GraphQL calls to ~1 per TTL window instead of 1 per page view |
| ✅ Fixed | Medium | Jira sync history | [sync.ts:165-179](../src/lib/performance/sync.ts) (`pruneHistory`) | Runs an unfiltered `GROUP BY issuekey` subquery-based DELETE on **every** sync tick, not throttled | Per-sync DB cost scales with total `jira_table_history` row count, not with that sync's actual delta | Works against the retention fix's own goal of capping cost as history grows | Throttle to run at most once/day, independent of sync cadence | Keeps per-sync DB cost flat as history grows |
| ✅ Fixed | Medium | Jira sync — no run tracking | [sync.ts:238-254](../src/lib/performance/sync.ts) vs [scm/scheduler.ts:63-88](../src/lib/scm/scheduler.ts) | Jira sync only writes a generic `AuditLog` row *after success*; SCM already has a `ScmSyncRun` table (`status: running/success/failed`, `startedAt`/`finishedAt`, indexed) | A failed/timed-out Jira sync leaves **zero** DB trace — can't diagnose frequency/failure drift after the fact | Diagnosability gap; this is exactly the kind of thing the 08-19 "44 syncs/week" incident had to be reconstructed without | Add a Jira `SyncRun` equivalent, mirroring the SCM model (and use it for the concurrency lock above) | Makes future sync-cadence incidents directly queryable instead of inferred |
| ✅ Fixed | Medium | Jira incremental window | [sync.ts:301-304](../src/lib/performance/sync.ts) (`runIncrementalJiraSync`) | `-{minutes}m` JQL window has no upper bound | If the scheduler is down for an extended period, "incremental" silently becomes a full-resync-sized window without the full-sync page-cap review path | Unpredictable worst-case sync cost after any extended downtime | Cap the window; fall back to `runJiraSync` past a threshold (mirrors the existing no-`last_sync_at` fallback) | Predictable worst-case cost after downtime |
| ✅ Fixed | Medium | API HTTP caching | All `src/app/api/performance/**/route.ts` | No route sets `Cache-Control`; only CSV export sets `no-store` | Every browser revisit/tab-switch/back-navigation re-downloads full JSON even inside the server's own Redis TTL window | Server-side `cached()` protects Postgres but nothing protects the Vercel function invocation or repeat browser fetches | Add `Cache-Control: private, max-age=<TTL>, stale-while-revalidate` (private — payloads are visibility-scoped) | Removes function invocations for same-session revisits |
| ⬜ Open | Medium | Jira changelog N+1 | [jira.ts:364-461](../src/lib/performance/jira.ts) | Per-issue changelog HTTP fan-out to Jira Cloud (capped `CHANGELOG_ISSUE_CAP=100`, concurrency 5); caching added around it (`reported-detail`) but the fan-out itself is unchanged | Cold-cache cost per window unchanged from before F11; only re-run cadence reduced | Third-party (Jira) cost, not Supabase egress | Persist changelog-derived durations on sync instead of live N+1 (prior doc's "long-term" item, still not done) | Would remove third-party N+1 entirely, larger effort |
| ✅ Fixed | Low | Frontend duplicate fetch | [performance/people/page.tsx:1-24](../src/app/(authenticated)/performance/people/page.tsx) + [PeopleTable.tsx:24-62](../src/components/performance/PeopleTable.tsx) | Server Component page has `getCurrentUser()` available but renders a client table that independently `fetch()`es `/api/performance/people` on mount | SSR → hydrate → client fetch → second auth check → render, for "one small response" per the component's own comment | Extra round trip + extra function invocation + loading flicker, fully avoidable | Fetch server-side in the page, pass as a prop; client component only owns search/filter UI state | Eliminates one full request cycle per page view |
| ◻ No action | Low | GraphQL residual | [github.ts:65-79](../src/lib/scm/github.ts) | `reviews(first:50)`/`comments(first:50)` fields are already minimal (login+timestamp only) — size is from the page cap, not extra fields | Flat per-PR cost regardless of actual review/comment count | Small residual of F12; mostly unavoidable given "full reviewer list" is a real requirement | Leave as-is unless telemetry shows counts are consistently far below 50 | Marginal only |
| ✅ Fixed | Low | GitHub sync window | [api/scm/sync/route.ts:46-47](../src/app/api/scm/sync/route.ts) | Manual-trigger default window is a fixed 14 days, not relative to `scm.last_sync_at` like the scheduler | Manual triggers re-pull up to 14 days even right after a sync | Redundant re-fetch on repeated manual triggers | Default manual window to the scheduler's incremental window when no dates are passed | Avoids redundant re-fetch of already-synced days |
| ✅ Fixed | Low | REST pagination gap | [github.ts:342-442](../src/lib/scm/github.ts) | Commits/issues/comments REST calls fetch page 1 only (`per_page=100`), no loop, unlike the GraphQL PR path | Repos with >100 in-window items silently drop older ones | Correctness gap, not a volume/egress issue (under-fetches) | Add bounded pagination (~5 pages) matching the PR path | Fixes silent data loss for active repos |
| ✅ Fixed | Low | Cosmetic | [sync.ts:20](../src/lib/performance/sync.ts) | Comment says `IN_CHUNK` sized for "SQLite bind-variable limit" — prod DB is Postgres | No functional bug, 400 is still fine for Postgres | Documentation accuracy only | Update comment | N/A |
| ◻ No action | Low (no action) | History SELECT width | [issues.ts:402-421](../src/lib/performance/issues.ts) | Still selects `summary`/`parentSummary`/`chartTimeInStatus` for every caller of the now-shared `loadIssuesCached` | Rollup-only callers (leaderboard sort, export) pay for bytes they don't read | Small, and splitting the select would undo F1's "one shared read" design | Leave as-is; the tradeoff is already documented in the 08-24 doc | N/A |

**Legend:** ✅ Fixed = implemented on `fix/egress-audit-2026-08-25-followups` (PR [#67](https://github.com/gabesx/performance/pull/67), not yet merged as of this writing). ⬜ Open = not yet started. ◻ No action = audited and deliberately left as-is.

---

## Top 10 Highest-Impact Optimizations

1. **Raise `performance.cache_minutes_team`/`cache_minutes_user_detail` off the 15-min default.** Zero code, ops-only, and every other DB-read fix from the prior two audits compounds with this one — it's the only "still open" item from 08-24 that's this cheap.
2. **Fix the Confluence drill-down route to read from Postgres, not live CQL.** It's the single remaining place where the F5 persistence work (already shipped everywhere else) wasn't applied — an easy, contained fix with an existing function to call.
3. **Add a DB-level concurrency lock for Jira sync (and the same for GitHub sync).** Both currently rely only on in-process guards; cron + manual trigger overlap would silently double third-party API traffic on both integrations. Highest-severity *risk* item even though it may not have fired yet.
4. **Add retry/backoff to `jiraFetch` and to GitHub's REST/GraphQL calls.** Neither integration has any resilience against the other side's own rate limiting today — a single 429 aborts a whole Jira sync run.
5. **Fix the two frontend date-picker inputs missing the draft/apply gate** (`PersonPerformanceView`, `DashboardToolbar`/`GithubDashboardView`). The pattern to copy already exists four other places in this same codebase — this is a "finish the job" fix, not new design.
6. **Fix the no-`where` roster scan on the person-profile page.** New finding outside the two prior audits' stated scope (`src/lib/performance/*`); turns a full-table read into an indexed single-row lookup on one of the busiest pages.
7. **Add indexes on `JiraTableHistory`'s date columns.** The date-filtering logic that needs them was added recently (the star-schema-fallback fix); the supporting index wasn't added alongside it.
8. **Add a Jira `SyncRun` table mirroring SCM's `ScmSyncRun`.** Closes a diagnosability gap (failed Jira syncs currently leave no trace) and is a natural place to also hang the concurrency lock from #3.
9. **Cache the GitHub roster-mapping endpoint.** Currently a full, uncapped org crawl on every page view by an admin — low-traffic route, but a needless full-cost operation each time.
10. **Add private `Cache-Control` headers to the JSON API routes.** Doesn't touch the DB-layer cache at all — this is purely about not re-sending identical payloads to the same browser session inside the TTL window.

## Egress Hotspots

- Confluence drill-down (`confluence-pages/route.ts`) — only remaining live-CQL path.
- `jira_table_history`/`jira_issues` reads on cache miss — now single-shared and date-scoped, but still the largest single read in the app by row count; benefits directly from #1 and #7 above.
- GitHub GraphQL PR fetch — largely fixed; residual is the `first:50` page cap, low priority.
- App→browser JSON with no `Cache-Control` — repeat-visit cost, not DB cost.

## Heavy Load Hotspots

- `pruneHistory()`'s ungrouped full-table scan, run on every sync tick.
- Roster page's full org crawl + full commit-identity distinct scan, on every view.
- Person-profile page's no-`where` roster `findMany`.
- Jira/GitHub sync concurrency risk (double crawl if cron and manual ever overlap).

## Quick Wins

- Raise `cache_minutes_team`/`cache_minutes_user_detail` defaults (ops or one-line default change).
- Point `confluence-pages/route.ts` at `loadConfluencePersonPageList` instead of the live fetch.
- Add draft/apply state to the two remaining date-picker components (copy existing pattern).
- Add a `where` clause to the roster lookup in `people/[id]/page.tsx`.
- Fix the stale SQLite comment in `sync.ts:20`.
- Cap the incremental Jira sync's JQL window.
- Throttle `pruneHistory()` to run at most once/day.

## Architectural Improvements

- Checkpointed/streamed full Jira sync (ingest per page instead of buffer-then-write).
- Unified `SyncRun` table + DB-backed concurrency lock, shared across Jira/GitHub/Confluence sync (SCM already has the shape; Jira and Confluence don't).
- Persist Jira changelog-derived durations on sync instead of live per-issue N+1 on read.
- Private `Cache-Control` on GET APIs, scoped correctly per-user.

---

## 2. Jira Sync Optimization Findings

| Status | Priority | Component | File | Problem | Current Behavior | API Calls | Data Transferred | Recommended Optimization | Expected Benefit |
|---|---|---|---|---|---|---|---|---|---|
| ✅ Fixed | High | Full sync checkpointing | [jira.ts:278-337](../src/lib/performance/jira.ts), [sync.ts:281-288](../src/lib/performance/sync.ts) | No resumable checkpoint; all pages buffered in memory before any DB write | Failure on page N of M restarts the whole fetch from page 1 | Up to 1000 pages × 100 re-issued per retry | Full result-set re-transfer per retry | Ingest per page/batch instead of buffer-then-write | Avoids full-cost retries on large syncs |
| ✅ Fixed | High | Retry/backoff | [jira.ts:59-75](../src/lib/performance/jira.ts) (`jiraFetch`) | No retry, no backoff, no 429/`Retry-After` handling anywhere | One transient failure aborts the whole run | N/A (absence of resilience) | N/A | Bounded retry + backoff, honor `Retry-After` | Fewer full-sync aborts |
| ✅ Fixed | Medium | Retention prune cost | [sync.ts:165-179](../src/lib/performance/sync.ts), called from `sync.ts:235` unconditionally | Ungrouped `GROUP BY issuekey` DELETE subquery runs every sync tick | Cost scales with total table size, not that sync's delta | 0 Jira calls / 1 full Postgres scan per sync | N/A | Throttle to ≤1×/day | Flat per-sync DB cost as history grows |
| ✅ Fixed | Medium | Incremental window bound | [sync.ts:301-304](../src/lib/performance/sync.ts) | `-{minutes}m` JQL window uncapped | Extended downtime → silently huge "incremental" window | Unbounded worst case | Unbounded worst case | Cap window; fall back to full sync past a threshold | Predictable worst-case cost |
| ✅ Fixed | Low (cosmetic) | Stale comment | [sync.ts:20](../src/lib/performance/sync.ts) | `IN_CHUNK` comment cites SQLite; DB is Postgres | No functional issue | — | — | Update comment | Docs accuracy only |

**Already fixed, verified in current code (not re-flagged):** field-selected search (no full-issue/`expand=changelog` fetch), `updated`-based incremental JQL with 15-min overlap buffer and full-sync fallback when no checkpoint exists, `nextPageToken` pagination capped at 1000 pages, one-time-per-sync status/user metadata upserts, changelog fetching kept out of the routine sync loop entirely, scoped (not full-table) backfill reads, `raw_payload` excluded from backfill's history select, retention pruning enabled by default with the Date-binding bug fixed, cache-version bump gated on `written > 0`, and sync cadence centralized with the correct 1440-minute default.

## 3. Jira Sync History Findings

| Status | Priority | Component | File | Problem | Storage Impact | Egress Impact | Recommended Optimization |
|---|---|---|---|---|---|---|---|
| ✅ Fixed | Medium | Missing index | [prisma/schema.prisma:212-247](../prisma/schema.prisma) | Only `[issuekey, syncedAt]` composite index; prune's ungrouped `synced_at` scan and the shared date-window read aren't served by it | No unbounded growth (30-day retention active) but scan cost scales with row count | None (server-side only) | Add supporting index or a denormalized "latest per issuekey" structure |
| ✅ Fixed | Medium | No Jira `SyncRun` table | [sync.ts:238-254](../src/lib/performance/sync.ts) vs [scm/scheduler.ts:63-88](../src/lib/scm/scheduler.ts) | Only a post-success `AuditLog` row exists; no running/failed state tracked | N/A | N/A | Add a `SyncRun` table mirroring SCM's, also usable for the concurrency lock |
| ◻ No action | — (verified, no action) | History row content | [sync.ts:68-99](../src/lib/performance/sync.ts) (`toHistoryRow`) | Only typed columns written; no raw API response or changelog persisted; fingerprint-deduped (only actual changes get a new row) | Bounded to real field changes | — | Already efficient |
| ◻ No action | — (verified, no action) | Sync-history UI/API | grep across `src/app` | No route/component lists sync history in bulk; `/api/performance/sync` returns only the just-completed result | N/A | No unbounded egress route exists today | N/A — flag only if a history-listing feature is added later |
| ◻ No action | — (verified, no action) | Audit report size | [audit.ts:57-109](../src/lib/performance/audit.ts) | Returns aggregate counts + capped sample (≤20 keys/category), not row dumps, despite chunked full-table scanning server-side | — | Small, bounded response regardless of table size | Already efficient |

**Note:** the `JiraSyncLock` single-row mutex added earlier this branch has been replaced by `jira_sync_runs` (migration `20260825000003_jira_sync_run`), which is the `SyncRun` table this row asked for — its partial unique index on `status='running'` gives the same concurrency guarantee, plus actual start/finish/error history per run.

## Jira Sync Top 5 Optimizations

1. **Checkpointed/streamed full sync** — the one path with a real "restart from scratch" failure mode.
2. **Retry/backoff on `jiraFetch`, especially 429 handling** — zero resilience exists today, cheap to add centrally.
3. **A Jira `SyncRun` record mirroring SCM's** — closes the diagnosability gap that made the 08-19 "44 syncs/week" incident hard to reconstruct.
4. **Cap the incremental JQL window + add the missing `JiraTableHistory` date index** — both are "fine today, degrades gradually" issues.
5. **Confirm production `auto_sync_interval_minutes` is 1440 and add an environment guard on the local dev ticker** — the code default is correct, but a stale DB-stored setting or a local process pointed at prod would silently reproduce the original incident.

## Jira Sync Quick Wins

- Fix the stale SQLite comment (`sync.ts:20`).
- Verify prod `auto_sync_interval_minutes = 1440` (ops-only).
- Cap the incremental sync window with a `Math.min` guard.
- Throttle `pruneHistory()` to run at most once/day instead of every tick.

## Jira Sync Architectural Improvements

- Checkpointed/streamed full sync (ingest per page).
- Formal `SyncRun` tracking table, shared shape with SCM's.
- DB-level concurrency guard (unique partial index on `status='running'`, or a Postgres advisory lock) covering cron + manual + local-ticker triggers together.
- Environment safety for the local ticker — gate on more than just the interval setting, since the original incident was exactly a stale-setting-plus-local-ticker combination.
- Consolidate Jira/SCM/Confluence onto one shared sync-run abstraction instead of three independently-evolved ones (SCM has `ScmSyncRun`; Jira and Confluence don't).

---

## Appendix — F1–F15 verification detail (from `egress-audit-followup.md`)

| ID | Status | Evidence |
|---|---|---|
| F1 | Fixed | `issues.ts:589` `loadIssuesCached()`; Team/export/leaderboard share one key (`team.ts:351`), no more `_v3` split |
| F2 | Fixed | `cache.ts:40` `REDIS_VALUE_SIZE_CAP_BYTES`; oversized values log + fall back to memory instead of silently failing |
| F3 | Fixed | `backfill.ts:9-35` `HISTORY_SELECT` excludes `rawPayload`, used by both scoped and unscoped reads |
| F4 | Open | `settings.ts:61-62` still `15` for both `cache_minutes_team` and `cache_minutes_user_detail` |
| F5 | Fixed (core) | `confluence.ts:371-449` `syncConfluenceActivity()` persists locally, wired into daily cron; **but** `confluence-pages/route.ts:51` still live — see new finding above |
| F6 | Fixed | `trends/github/route.ts:82`, `trends/confluence/route.ts:101` — unscoped keys, filter after read |
| F7 | Fixed | `UserDetailView.tsx` no longer calls `/api/performance` |
| F8 | Fixed | `events/route.ts:176-183` omits summary on drill-down |
| F9 | Fixed | `people/[id]/route.ts:58` key has no viewer id |
| F10 | Fixed | `issues.ts:492-529` star-schema fallback now date-bounded |
| F11 | Partial | Caching added (`reported-detail/route.ts:57-113`); underlying per-issue Jira changelog fan-out unchanged |
| F12 | Partial | `changedFiles` dropped (`github.ts:63-64`); `reviews(first:50)`/`comments(first:50)` left as-is by design |
| F13 | Open | No route sets `Cache-Control` except CSV's `no-store` |
| F14 | Structurally harder | Fixing conflicts with F1's shared-read design; tradeoff already documented in the 08-24 doc |
| F15 | By design | Analytics/Speed Insights unchanged, doc already said to keep |
