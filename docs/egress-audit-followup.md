# Egress Audit — Residual After the 2026-08-19 Fixes

Follow-up to [`optimization_engress.md`](./optimization_engress.md). That doc's
six fixes (backfill scoping, retention, dashboard/events caching, cache-key
version churn, sync cadence) are now in code. This is a re-audit of the
current source (2026-08-24, `feat/digest-cron-quality-split-and-cache-fixes`)
to find what's still moving unnecessary bytes.

**Caveat:** there is no live billing/telemetry pull behind the numbers below.
Weekly figures are order-of-magnitude estimates — the 2026-08-19 measured
baseline (46 MB dataset, ~4.8 GB/week Postgres→app) applied across the
current code paths, a 15-minute default cache TTL, and ~30 actors. Treat them
as relative sizing between findings, not a bill.

| Metric | Value |
|---|---|
| Weekly DB egress, Aug 19 baseline (before fixes) | ~4.8 GB |
| Original plan items now shipped | 6 / 6 |
| Likely remaining egress, all channels | ~2–3 GB/week |
| `cache_minutes_team` default | 15 min (rebuilds often) |

## Already shipped — do not re-do

| Fix | Where | Effect |
|---|---|---|
| Scoped backfill | `backfill.ts` `runBackfillFromHistory(issueKeys)` | 61 MB/run → <1 MB on routine sync |
| Retention default 30d | `settings.ts` `history_retention_days: 30` | Caps history table; confirm prod value ≠ 0 |
| Dashboard + Events cache | `scmDashboardQuery.ts` / `events/route.ts` | Unscoped window cache, scope after read |
| Commit aggregation in SQL | `loadCommitDaily` + events `loadCommitAggregates` | Does not pull commit rows into Node |
| Events login drill SQL | `events/route.ts` login out of DB key | Detail computed from cached window |
| Bump cache only on writes | `backfill.ts` `written > 0` | No-op backfill no longer invalidates everyone |
| Team/export/leaderboard/workload/dashboard/events keys | visibility after cache | Not 30× the same payload |
| `quality-items` + `reported-detail` share | `performance:issues_raw:{range}` | One `loadIssues` per window for both drills |
| People BFF | `personPage.ts` + `people/[id]/route.ts` | Was 7 fetches / 4× `loadIssues` |
| Trends Jira unscoped key | `trends/jira/route.ts` | Filter after cache |

## Current egress flows

Four networks, not one: Supabase bills Postgres→Vercel, Vercel bills
function→browser, Atlassian/GitHub bill inbound to the function, Upstash
bills Redis GET/SET of cached JSON (and silently drops values over ~1 MB).

| Hop | What moves | When | Compression |
|---|---|---|---|
| Postgres → Vercel (icn1) | `jira_table_history` / `jira_issues` / `scm_activities` via Prisma | Cache miss on any read route, plus sync/backfill | None (Postgres wire) |
| Vercel → browser | JSON APIs (paginated team rows; full events/dashboard payloads) | Every navigation; no `Cache-Control` on APIs | gzip/br at the edge (default) |
| Jira / Confluence / GitHub → Vercel | JQL/changelog, CQL pages, GraphQL PR+reviews+comments | Sync cron + Confluence on Team/Trends cache miss | HTTPS; payloads still large |
| Vercel ↔ Upstash Redis | Serialized cache values (team rows, SCM windows, issue sets) | Every `cached()` hit/miss | JSON; SET fails above ~1 MB → memory-only |

## Top remaining sources (est. GB/week)

Assumptions: 30 actors, shared semester window, cache TTL 15 min, history
mode on, Confluence enabled, daily GitHub sync.

| Source | Est. GB/week |
|---|---|
| Repeated `loadIssues` (DB→app) | 1.4 |
| History columns incl. `raw_payload` | 0.6 |
| App→browser JSON (uncached HTTP) | 0.35 |
| Live Confluence CQL | 0.4 |
| GitHub GraphQL sync (inbound) | 0.3 |
| Redis miss / 1 MB cap | 0.25 |
| Jira changelog N+1 | 0.2 |
| Star-schema fallback (if history off) | 0.15 |

**Biggest remaining lever is not a new cache wrapper.** Team, Leaderboard,
Export, Workload, User detail, Trends Jira, and the People BFF each call
`loadIssues()` on their own cache key. Leaderboard/export still use
`performance:team_filtered_rows:…` while Team uses `_v3` — they do not
share, despite comments that say they do. One shared `issues_raw` layer
would cut the largest remaining Postgres read.

## Detailed findings

| ID | Location | Sev | Why it still moves bytes | Est. save | Effort | Pri |
|---|---|---|---|---|---|---|
| F1 | `loadIssues()` × 8 routes; Team `_v3` vs export/leaderboard unversioned key | High | Same date window rebuilt from history SQL independently. Team cache comment even says it cannot share with export/leaderboard. | 40–60% of remaining DB reads | M | P0 |
| F2 | `cached()` Redis SET ~1 MB cap (`cache.ts`) | High | Semester issue sets and SCM windows can exceed 1 MB JSON. SET fails, L2 unused, every cold isolate re-reads Postgres. | Removes most multi-instance duplicate reads | M | P0 |
| F3 | `jiraTableHistory.findMany` with no `select` (backfill + unscoped reset) | High | `raw_payload` (full Jira JSON) rides along. Classification only needs the typed columns already selected in `loadIssues` history SQL. | ~50–80% of those row bytes | L | P0 |
| F4 | `settings.cache_minutes_team` default 15 | Med | Aug 19 plan assumed 240. At 15 min a shared Team window rebuilds ~96×/day instead of ~6×, and each rebuild re-hits Confluence. | Up to ~10× fewer misses (ops) | L | P1 |
| F5 | `fetchConfluenceActivityCounts` on Team cache miss | Med | Live CQL, 50×40 pages × created+updated, every Team miss. Not stored locally. Trends Confluence repeats it on a scoped key. | 0.2–0.5 GB/week if enabled | M | P1 |
| F6 | `trends/github` + `trends/confluence` cache keys include visibility | Med | Jira trends already filter after cache. These two still embed `scopeKey` → up to 30 rebuilds of the same Atlassian/GitHub work. | Near-duplicate of F1 for those routes | L | P1 |
| F7 | `UserDetailView` `loadTeamRow` → `GET /api/performance?search=name` | Med | Pulls the Team builder (and Confluence) to find one row. `search` is in the Team cache key, so it misses the unfiltered Team entry and reruns `loadIssues`. | One extra full issue read per profile view | L | P1 |
| F8 | `EventsView` `loadDetail` second `GET /api/performance/events?login=` | Med | DB is cached (good). Browser still downloads the full events JSON again; `login` is not in the cache key so the body is the whole summary plus one detail. | ~50% of events app→browser on drill-down | L | P2 |
| F9 | `people/[id]` cache key includes actor `user.id` | Med | Payload is already 404-gated. Authorized viewers of the same person rebuild the same BFF (issues + changelog + SCM dashboard). | Up to 30× for a popular profile | L | P2 |
| F10 | `loadIssues` star-schema branch: `findMany` + include all relations, no date `where` | Med | Only if history mode is off/empty. Pulls entire `jira_issues` graph (~18 MB measured). | Avoid 18 MB/miss | M | P2 |
| F11 | `walkChangelogs` (`jira.ts`) per issue on People BFF / reported-detail / status-log | Med | HTTP N+1 to Jira Cloud, not Postgres. Needed for days-in-status; `CHANGELOG_ISSUE_CAP` caps it but still chatty. | Third-party, not Supabase | H | P2 |
| F12 | GitHub GraphQL PR query: `reviews(first:50)+comments(first:50)` per PR | Med | Inbound GitHub→Vercel. Daily incremental window is capped (45d lookback) but each PR blob is fat vs what SCM metrics use. | 30–70% of GraphQL bytes | M | P2 |
| F13 | API JSON: no `Cache-Control` (only CSV sets `no-store`) | Low | Browsers re-download on every client navigation. Edge gzip helps size, not request count. Auth cookies make public CDN unsafe — private cache only. | App→browser repeats, not DB | L | P2 |
| F14 | History SQL still selects `summary`, `parent_summary`, `chart_time_in_status` | Low | Team math needs type/status/dates/points/people, not summaries. People/drill-downs do need `summary` — split select lists, don't drop globally. | 10–30% of history result bytes on Team | M | P3 |
| F15 | Vercel Analytics + Speed Insights (`layout.tsx`) | Low | Tiny beacons per page. Keep unless on a strict bandwidth budget. | <10 MB/week | L | P3 |

## Quick wins (zero or near-zero code)

- **Ops: TTL + retention.** Raise `performance.cache_minutes_team` toward
  120–240 if leadership accepts up-to-N-minute staleness (sync is daily
  anyway). Confirm production `history_retention_days` is 30, not 0. Zero
  code.
- **Omit `raw_payload` on history reads.** Add `select:` to
  `findHistoryRowsForKeys` / the unscoped `findMany` in `backfill.ts`.
  `loadIssues` history SQL already omits `raw_payload` — backfill does not.
- **Unscope GitHub/Confluence trend keys.** Copy `trends/jira`: cache the
  full person map, filter `visibleAccountIds` / `visibleLogins` after the
  read. Low risk; tests already exist for Jira.
- **Stop User detail from hitting Team.** Drop the `loadTeamRow` fetch.
  People BFF already has score / quality / utilization. Expose the few
  remaining fields on `/api/users/:id/performance` instead.

## Medium-term

- **Shared `issues_raw` cache (P0).** One `cached(loadIssues(start, end))`
  used by Team, export, leaderboard, workload, user detail, trends Jira,
  quality-items, People BFF. Keep per-route keys only for derived rows.
  Align Team `_v3` vs unversioned keys so Confluence-only fields live
  beside, not instead of, the issue set.
- **Cache values that fit Redis.** Store compact derived rows (team
  metrics, SCM aggregates), not `NormIssue[]` with summaries. If a value is
  > ~800 KB, skip Redis on purpose and log the size — today the failure is
  silent and looks like "cache is on."
- **Persist Confluence locally.** Snapshot CQL into a small table on the
  daily sync, same as Jira history. Team/Trends then read Postgres (cached)
  instead of live wiki search. Last-touched semantics already match the v1
  spec.
- **Events drill-down body.** First list response can omit detail.
  Drill-down route returns only `{ detail }` (still from the same cached
  window) so the browser doesn't download the summary twice.

## Long-term

Date-filter the star-schema branch (created/updated/resolved) so
history-off never scans 18 MB. Slim GitHub GraphQL to the fields SCM KPIs
actually use. Persist Jira changelog slices used for days-in-status instead
of live N+1. Add private `Cache-Control` on GET APIs (`max-age` matching
TTL, `Vary: Cookie`) — never put session JSON on a public CDN. Confirm
Vercel `icn1` vs Supabase region; cross-region multiplies every remaining
byte.

## Tradeoffs — when "less egress" costs more

| Optimization | Watch for |
|---|---|
| Longer TTL | Stale Team/Confluence until next miss; operators already have `refresh=true` |
| Shared `issues_raw` | Memory on the isolate (full `NormIssue[]` once, not 8 times) |
| Redis for huge blobs | Upstash billed by command; already fails silently over 1 MB |
| Persist Confluence | More Postgres storage + sync duration; less live CQL |
| Slim history SELECT | People/drill-down must keep `summary` — split callers |
| HTTP cache on APIs | Must be private; public CDN would leak scoped JSON |

## Top 10 actions

| # | Action | Impact × ease | Do not |
|---|---|---|---|
| 1 | Shared `loadIssues` cache for all same-window readers; stop Team `_v3` from isolating export/leaderboard | Highest DB save, medium code | Merge incompatible row shapes into one JSON blob |
| 2 | `select` without `raw_payload` on history backfill reads | High × easy | Drop the column from sync writes |
| 3 | Log Redis SET size; cache aggregates not issue arrays | High × medium | Raise the Upstash plan just to store 5 MB blobs |
| 4 | Set prod `cache_minutes_team` to 120–240 if daily sync is enough | High × trivial | Pretend live JQL needs 15 min if live JQL is off |
| 5 | Unscope GitHub + Confluence trend cache keys | Medium × easy | Cache a 403/empty scoped result as "all" |
| 6 | Remove User detail's `/api/performance?search=` fetch | Medium × easy | Leave `search` in the Team key if anything else uses it for one person |
| 7 | Confirm prod `history_retention_days = 30` | Stops growth × trivial | Prune if a report needs snapshots older than 30d |
| 8 | Events drill-down: return `detail` only | App→browser × easy | Skip auth/scope on the second call |
| 9 | People BFF cache key = person+range, not viewer id | Medium × easy | Skip the 404 scope check |
| 10 | Snapshot Confluence on sync (optional) | Kills live CQL × more work | Block Team page on wiki outage — keep current degrade-to-zero |

## Estimated reduction and cost

If F1+F2+F3+F4 land: ~50–70% of remaining Postgres→app egress, roughly
1–2 GB/week saved. At typical cloud egress list price (~$0.09/GB), 1.5
GB/week ≈ 6 GB/month ≈ $0.50/month — the win is quota headroom and latency,
not a large invoice line. Do not trade correctness for that: raising TTL
(F4) increases staleness up to the TTL; the shared issue cache (F1) must
still apply `inDateScope` and §2.4 after the read; omitting `raw_payload`
(F3) is safe only on read paths that never persist that column.

Re-measure with `pg_column_size` / Vercel Fast Data Transfer after F1–F4
land — no live billing API was used to produce the estimates above.
