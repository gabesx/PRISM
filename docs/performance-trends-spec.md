# `/performance/trends` Reverse-Engineering Reconstruction Specification

Document status: **Source-of-truth reconstruction spec**
Route: **`/performance/trends`**
Evidence basis: repository source code, tests, schema, configuration
Confidence model: CONFIRMED / INFERRED / ASSUMED / UNKNOWN

---

## 1. Mission

Rebuild `/performance/trends` — a multi-source per-person performance trends page combining Confluence, Jira, and GitHub activity with a team-level defect/bug quality chart — with behaviorally equivalent functionality.

---

## 2. Dependency Graph

```text
/performance/trends
├── page.tsx (server) → PerformanceTrendsView (client, 559 lines)
│   ├── GET /api/performance/trends/meta → departments + visibility info
│   ├── GET /api/performance/trends → buildTrends (Jira velocity + quality)
│   ├── GET /api/performance/trends/jira → buildJiraPersonThroughput
│   ├── GET /api/performance/trends/github → buildScmPersonTrends
│   └── GET /api/performance/trends/confluence → fetchConfluencePersonBuckets
│
├── TrendChart (SVG bar chart, 78 lines)
├── PersonTrendTable (sparkline + delta table, 116 lines)
├── SyncAgeChip (shared)
├── InfoTip (shared)
├── ListModal (shared)
├── Sparkline (shared)
├── DeltaPill (shared)
│
├── trends.ts (buildTrends — velocity + quality bucketing, 163 lines)
├── trendsScope.ts (parseDivisions — department filter)
├── jiraPersonTrends.ts (buildJiraPersonThroughput, 49 lines)
├── scmPersonTrends.ts (buildScmPersonTrends, 189 lines)
├── confluence.ts (fetchConfluencePersonBuckets — live CQL)
│
Shared: auth.ts, nav.ts, actor.ts, visibility.ts, roster.ts,
        config.ts, cache.ts, dateRange.ts, dates.ts, issues.ts
```

---

## 3. Page Overview

### Route
`/performance/trends`

### Purpose
Multi-source per-person activity trends combining:
1. **Confluence** — pages created/updated per person.
2. **Jira** — completed story points and tasks per person.
3. **Defects & Bugs** — team-level quality over time (bar chart) with priority/severity breakdown and drill-down.
4. **GitHub** — PRs merged, commits, tasks closed, reviews, comments per person.

All with time-bucket sparklines, period-over-period deltas, and configurable granularity (week/month).

### Access
- `admin`, `manager`, `supervisor` (via `canViewEngineeringSections`).
- Requires `access_performance` permission.
- Data scoped by actor visibility (§2.4).

### Entry Points
- Direct URL: `/performance/trends`.
- Nav sidebar: "Trends" under Engineering group with hint "Performance trend section".

---

## 4. Server Page

**File:** `src/app/(authenticated)/performance/trends/page.tsx`
- `export const dynamic = "force-dynamic"`.
- Auth + role gate.
- Computes default start from latest `JiraTableHistory` / `JiraIssue` created dates (semester logic).
- End date: `todayStr()` (server app timezone).
- Renders `<PerformanceTrendsView startDate={start} endDate={end} />`.

---

## 5. API Specifications

### 5.1 Meta Endpoint: `GET /api/performance/trends/meta`

**Purpose:** Provide filter metadata (departments + whether actor has unrestricted visibility).

**Response:**
```json
{ "success": true, "unrestricted": true, "departments": ["Backend", "QA", "Apps"] }
```

- `unrestricted`: true when `visibleIds === null` (enables department filter UI).
- `departments`: distinct divisions from `squadRosterMember`, sorted alphabetically.

---

### 5.2 Main Trends: `GET /api/performance/trends`

**`maxDuration = 120`**

**Parameters:**
| Param | Required | Default | Description |
|-------|----------|---------|-------------|
| `start_date` | Yes | — | YYYY-MM-DD |
| `end_date` | No | null (open) | YYYY-MM-DD |
| `granularity` | No | "month" | "week" or "month" |
| `jira_user_id` | No | — | Single-person scope |
| `divisions` | No | — | Comma-separated department filter |
| `refresh` | No | — | "true" bypasses cache |

**Scope logic:**
- Team (default): throughput credited to any visible user by assignee/tester. Quality credited by reporter name.
- Per-user (`jira_user_id`): throughput by `issueMatchesUser`, quality by reporter name match. Out-of-scope → 404.

**Cache key:** `performance:trends:{scope}:{startDate}:{endDate}:{granularity}`

**Build:** Calls `buildTrends()` which produces:
- `buckets`: array of `TrendBucket` (period, label, completed_point, completed_task, defect_count, bug_count).
- `breakdown`: `{ by_priority, by_severity, severity_available }`.
- `quality_items`: capped at 500, most recent first.

**Response includes:** `buckets`, `breakdown`, `quality_items`, `jira_base_url`, `quality_meta` (defect/bug type names), `sync` (at + label).

---

### 5.3 Jira Person Trends: `GET /api/performance/trends/jira`

**`maxDuration = 120`**

**Parameters:** `start_date`, `end_date` (defaults to today), `granularity` (default "week"), `divisions`, `refresh`.

**Build logic:**
1. Compute previous same-length window: `prevStart = start - (end - start) - 1 day`.
2. Load issues spanning `[prevStart, endDate]`.
3. `buildJiraPersonThroughput`: attributes completed SP + tasks to assignees by time bucket.
4. `metricFromBuckets`: produces per-person `{ value, previous, change_pct, spark }`.
5. Filter to non-zero totals, sort by total desc, cap at 100.

**Response:** `{ success, granularity, period, rows, refreshed, cache }`.

---

### 5.4 GitHub Person Trends: `GET /api/performance/trends/github`

**`maxDuration = 120`**

**Parameters:** `start_date`, `end_date` (defaults to today), `granularity` (default "week"), `exclude_bots`, `divisions`, `refresh`.

**Build logic:**
1. Map visible Jira users → GitHub logins via squad roster.
2. `buildScmPersonTrends`: raw SQL for `(login, bucket)` counts of prs_merged, commits, tasks_closed, comments. Reviews parsed from PR metadata JSON.
3. `metricFromBuckets` for each metric.
4. Optionally filter out bots via `isBotActor`.

**Response:** `{ success, granularity, period, rows, refreshed, cache }`.

---

### 5.5 Confluence Person Trends: `GET /api/performance/trends/confluence`

**`maxDuration = 120`**

**Pre-checks:**
- `isConfluenceEnabled()` → false: `{ enabled: false, rows: [] }`.
- `getAtlassianSiteCreds()` → null: `{ enabled: true, configured: false, rows: [] }`.

**Build logic:**
1. Map visible Jira users → Atlassian account IDs.
2. `fetchConfluencePersonBuckets`: live CQL queries against Confluence REST API.
3. `metricFromBuckets` for created/updated metrics.
4. Drill-down page lists (title, URL, date) scoped to current period.
5. Cap at 100 people, sort by total desc.

**Response:** `{ success, enabled, configured, granularity, period, rows, warning, refreshed, cache }`.

---

## 6. Core Business Logic

### 6.1 `buildTrends` (`src/lib/performance/trends.ts`, 163 lines)

**Velocity bucketing:**
- Done issues only (`classifyStatus === "done"`).
- Bucketed by completion date: `resolutionDate ?? updatedDate`.
- Deduped by `issueKey`.
- Per bucket: `completed_point += effectiveSP(issue)`, `completed_task += 1`.

**Quality bucketing:**
- Defect/bug issues by type name match (`cfg.defectIssueTypeNames`, `cfg.bugIssueTypeNames`).
- Bucketed by report date: `createdDate ?? updatedDate`.
- Deduped by `issueKey:kind` (same issue can count as both if it matches both type lists, though unusual).
- Per bucket: `defect_count += 1` or `bug_count += 1`.

**Priority/severity breakdown:** aggregated across all quality items. `severity_available` flag set when any issue has a severity name.

**Quality items drill-down:** capped at `QUALITY_ITEMS_CAP = 500`, sorted most recent first.

**Period enumeration:** generates all buckets in [start, end] including empty ones, ensuring continuous x-axis.

### 6.2 Bucket Key Logic
- Month: `"YYYY-MM"` (first 7 chars of date).
- Week: Monday's `"YYYY-MM-DD"` (back to Monday via `(dayOfWeek + 6) % 7`).

### 6.3 Label Logic
- Month: `"Aug 2026"`.
- Week: `"Aug 3"` (month + day of the Monday).

### 6.4 `buildJiraPersonThroughput` (`jiraPersonTrends.ts`)
Per-person completed points/tasks by time bucket. Same completion logic as `buildTrends` velocity but attributed to individual assignees.

### 6.5 `buildScmPersonTrends` (`scmPersonTrends.ts`)
Raw SQL aggregation on `scm_activities`. Reviews extracted from PR `metadata.reviewers` JSON array. Produces per-login rows capped at top 100 by total activity.

### 6.6 `metricFromBuckets`
Converts a `Map<bucketKey, count>` into `PersonMetric`:
- `spark`: array of counts for current-period buckets.
- `value`: sum of spark.
- `previous`: sum of counts in buckets between `prevStartKey` and `startKey`.
- `change_pct`: `round(((value - previous) / previous) * 1000) / 10`, clamped to [-999, 999]. Returns 0 when both are 0, null when previous is 0 and current > 0.

### 6.7 Previous Window Calculation
`prevStart = new Date(startMs - (endMs - startMs) - 86400000)` — the equally-sized window immediately before the current one.

### 6.8 `parseDivisions` (`trendsScope.ts`)
Comma-separated string → lowercased `Set<string>` or null. Used by all 4 data routes for department filtering.

---

## 7. Client Component: `PerformanceTrendsView` (559 lines)

**File:** `src/components/performance/PerformanceTrendsView.tsx`

### State
| State | Type | Initial | Purpose |
|-------|------|---------|---------|
| `granularity` | "week"\|"month" | "week" | Time bucketing |
| `start` | string | server startDate | Date range start |
| `end` | string | server endDate | Date range end |
| `excludeBots` | boolean | true | Filter bot actors |
| `selectedDepts` | string[] | [] | Department filter |
| `deptOptions` | {canFilter, departments} | {false,[]} | Meta endpoint data |
| `defects` | Bucket[]\|null | null | Main trends data |
| `defectsLoading/Error` | — | — | — |
| `qualityMeta/Items` | — | — | Quality drill-down data |
| `breakdown` | priority/severity | null | Quality breakdown |
| `jiraBaseUrl` | string\|null | null | Jira link base |
| `sync` | {at,label}\|null | null | Sync metadata |
| `modal` | ModalState | null | Drill-down modal |
| `confluence` | {enabled,rows}\|null | null | Confluence data |
| `jira` | rows\|null | null | Jira person data |
| `github` | rows\|null | null | GitHub person data |
| Loading flags per source | boolean | true | — |

### Data Fetching
On mount and when `start` changes: **all 4 data endpoints fire in parallel** (via `setTimeout(..., 0)`):
1. `/api/performance/trends` → defects/quality chart.
2. `/api/performance/trends/jira` → Jira person table.
3. `/api/performance/trends/github` → GitHub person table.
4. `/api/performance/trends/confluence` → Confluence person table.

Meta endpoint fires once on mount.

All share same query params: `start_date`, `end_date`, `granularity`, `exclude_bots`, `divisions`.

### UI Sections (top to bottom)

#### 7.1 Header
- Title: "Trends" with `SyncAgeChip`.
- Subtitle text.
- Controls: date range (From/to), Exclude bots checkbox, Week/Month granularity toggle.

#### 7.2 Department Filter (conditional)
- Only shown when `deptOptions.canFilter` (unrestricted actor) and departments exist.
- Multi-select pill buttons (toggle on/off).
- Clear button when any selected.
- Count indicator.

#### 7.3 Confluence Section
- `SectionCard` title: "Trends — Confluence", subtitle: "Pages created & updated per person".
- `PersonTrendTable` with columns: Created, Updated.
- Confluence disabled state: "Confluence isn't enabled. Turn it on in Settings → Integrations."
- Metric cells clickable → opens Confluence page list modal.
- Empty: "No Confluence pages created or updated for the people assigned to you in this range."

#### 7.4 Jira Task Section
- `SectionCard` title: "Trends — Jira Task", subtitle: "Completed points & tasks per person".
- `PersonTrendTable` with columns: Completed points, Completed tasks.
- Empty: "No completed work for the people assigned to you in this range."

#### 7.5 Defects & Bugs Section
- `SectionCard` title: "Trends — Defects & Bugs", subtitle: "Defects & bugs by report date".
- **Info bar:** clickable totals (Defects/Bugs) → opens quality drill-down modal. Total count. Department scope indicator. Priority chips. `InfoTip` popover explaining defect vs bug definitions with priority/severity breakdowns.
- **Bar chart:** `TrendChart` with 2 series: Defects (#db2777 pink) and Bugs (#dc2626 red).
- Empty quality: "No defects or bugs reported in this range."
- Error: red text.
- Loading: "Loading…" or `opacity-50` on existing data.

#### 7.6 GitHub Section
- `SectionCard` title: "Trends — GitHub", subtitle: "Per-person activity this period vs prior".
- `PersonTrendTable` with columns: PRs merged, Commits, Tasks closed, Reviews, Comments.
- Empty: "No GitHub activity for the people assigned to you in this range."

#### 7.7 Modals
- **Quality modal** (`ListModal`): filtered by defect or bug. Shows issue key (Jira link), summary, reporter, priority, severity, date.
- **Confluence modal** (`ListModal`): shows page title (link), date.

---

## 8. Shared Components

### `TrendChart` (`src/components/performance/TrendChart.tsx`, 78 lines)
- Inline SVG grouped bar chart.
- ViewBox: `720 × 200`, padding top:14 right:8 bottom:26 left:8.
- Auto-scales to max across all series.
- Bar gap: 2px. Bar width computed from group count.
- X-axis labels thinned to every Nth when > 12 groups.
- Value labels shown above bars when ≤ 12 groups and single series.
- `<title>` on each bar for tooltip.
- Legend row when multiple series.
- `role="img"` with `aria-label`.

### `PersonTrendTable` (`src/components/performance/PersonTrendTable.tsx`, 116 lines)
- Per-person rows with name (linked to `/performance/people/{id}` when mapped), division sub-label.
- Per-metric columns: Sparkline, value (optionally clickable), DeltaPill (% change with color coding).
- Loading: `opacity-50` on tbody.
- Empty: centered text.

---

## 9. Date and Time Logic

- Server default: semester start from latest Jira data, end = `todayStr()`.
- All API routes use `parseYmdRange`. Main trends route accepts open end; others default to today.
- Bucket keys: week = Monday ISO date, month = "YYYY-MM".
- Previous window: equally-sized window immediately before current, used for delta calculations.
- Working days not used by trends (unlike team performance).
- Granularity: "week" (default for person tables and UI) or "month" (default for main trends route — **CONFIRMED** different defaults between main and person routes).

---

## 10. Filters and Controls

| Control | Type | Default | Persistence |
|---------|------|---------|-------------|
| Start date | date input | server start | local state |
| End date | date input | server today | local state |
| Granularity | toggle | "week" | local state |
| Exclude bots | checkbox | true | local state |
| Departments | multi-select pills | [] (all) | local state |

No URL parameter sync. Browser refresh resets all to defaults.

Department filter only visible to unrestricted actors. Departments sourced from roster `division` field.

---

## 11. State Management

All local React state. No URL sync. No Zustand/Redux/Context. No TanStack Query.

Each data source has independent loading/error state. Sources load in parallel. Changing any filter triggers a full reload of all 4 data endpoints.

---

## 12. Loading / Empty / Error States

### Loading
- Per-source independent loading states.
- Defects chart: "Loading…" when no prior data, `opacity-50` when refreshing.
- Person tables: `opacity-50` on tbody via `PersonTrendTable` loading prop.

### Empty
- Confluence disabled: special message.
- Each table has a specific empty label.
- Defects chart: "No defects or bugs reported in this range."
- Drill-down modals: "Nothing to show."

### Error
- Defects: red error text in card.
- Person tables: silently show empty rows on failure (catch → set empty array).
- Network errors: "Network error." for defects.

---

## 13. Permissions and Security

- All 5 routes: `access_performance` + `canViewEngineeringSections`.
- Actor visibility via `loadActorContext` + `visibleIds`.
- Department filter additionally narrows scope.
- Main trends route per-user scope enforces visibility (404 for out-of-scope).
- Person table routes use the same visibility narrowing.

---

## 14. Responsive Behavior

- Container: `max-w-6xl mx-auto px-4 py-6 sm:px-6`.
- Header controls wrap via `flex-wrap`.
- `TrendChart`: responsive via SVG `viewBox` + `width="100%"`.
- `PersonTrendTable`: `overflow-x-auto`.
- Section cards: `bg-white rounded-xl shadow-sm`.
- No explicit mobile-only behavior beyond flex wrapping.

---

## 15. Accessibility

**Implemented:**
- `TrendChart`: `role="img"`, `aria-label`, `<title>` tooltips on bars.
- Quality total buttons: `focus-visible:ring-2`.
- Semantic tables in `PersonTrendTable`.

**NOT IMPLEMENTED:**
- No `role="dialog"` on modals (uses `ListModal` — investigate separately).
- No ARIA sort attributes on tables.
- No live region announcements.

---

## 16. Performance Characteristics

- 5 parallel API requests on page load.
- Each data endpoint independently cached (TTL: `cfg.cacheMinutesTeam`).
- Quality items capped at 500.
- Person tables capped at 100 rows.
- `buildScmPersonTrends` uses raw SQL aggregation (never pulls all commits).
- Confluence uses live CQL with internal 45s timeout.
- `maxDuration = 120` on all data routes.

---

## 17. URL and Navigation

- No URL query sync.
- No deep linking for filters/date range.
- Browser refresh resets to server defaults.
- Modal state not persisted.
- Person names in tables link to `/performance/people/{id}`.

---

## 18. Internationalization

- No i18n framework.
- All strings hard-coded English.
- Month labels: `["Jan", "Feb", ..., "Dec"]`.
- Numbers: default JS formatting.

---

## 19. Configuration and Settings

| Setting | Default | Effect |
|---------|---------|--------|
| `performance.cache_minutes_team` | 15 | Cache TTL for all endpoints |
| `performance.defect_issue_type_names` | ["Defect",...] | Quality defect type matching |
| `performance.bug_issue_type_names` | ["Bug"] | Quality bug type matching |
| `jira.url` | "" | Jira browse link base |
| `performance.last_sync_at` | null | Sync age display |
| `performance.full_access_pool` | "squad" | Visibility default |
| Confluence integration settings | — | Enables Confluence section |

---

## 20. Repository Structure

```text
src/
├── app/(authenticated)/performance/trends/page.tsx
├── app/api/performance/trends/
│   ├── route.ts              (main Jira trends)
│   ├── meta/route.ts         (filter metadata)
│   ├── jira/route.ts         (per-person Jira)
│   ├── github/route.ts       (per-person GitHub)
│   └── confluence/route.ts   (per-person Confluence)
├── components/performance/
│   ├── PerformanceTrendsView.tsx  (559 lines)
│   ├── TrendChart.tsx             (78 lines)
│   ├── PersonTrendTable.tsx       (116 lines)
│   ├── SyncAgeChip.tsx
│   ├── ListModal.tsx
│   └── dashboard/
│       ├── AnalyticsPanels.tsx    (InfoTip)
│       ├── Sparkline.tsx
│       └── ui.tsx                 (DeltaPill)
├── lib/performance/
│   ├── trends.ts             (buildTrends, 163 lines)
│   ├── trendsScope.ts        (parseDivisions)
│   ├── jiraPersonTrends.ts   (buildJiraPersonThroughput)
│   ├── scmPersonTrends.ts    (buildScmPersonTrends, 189 lines)
│   └── confluence.ts         (fetchConfluencePersonBuckets)
```

---

## 21. Tests

### Existing (CONFIRMED)
- `scmPersonTrends.test.ts`: `bucketStart` (week→Monday, month→1st), `enumerateBuckets`.

### Gaps
- No tests for `buildTrends`.
- No tests for `PerformanceTrendsView`.
- No tests for any of the 5 API routes.
- No tests for `TrendChart` or `PersonTrendTable`.

---

## 22. User Interaction Flows

### Flow A: Initial Load
1. Server computes semester dates.
2. Client renders, fires meta + 4 data fetches in parallel.
3. Each section shows loading independently.
4. Data arrives, sections render.

### Flow B: Change Date Range
1. User edits start or end date input.
2. State updates.
3. All 4 data fetches re-fire.

### Flow C: Toggle Granularity
1. User clicks Week or Month.
2. State updates, all fetches re-fire.

### Flow D: Department Filter
1. User clicks department pill.
2. `selectedDepts` toggles.
3. All fetches re-fire with `divisions` param.

### Flow E: Quality Drill-Down
1. User clicks Defects or Bugs total in info bar.
2. Modal opens with filtered quality items.
3. Items show issue key (Jira link), summary, reporter, priority, severity, date.

### Flow F: Confluence Drill-Down
1. User clicks a cell value in Confluence table.
2. Modal opens with page list (title, URL, date).

---

## 23. Evidence Matrix

| Behavior | Evidence | Source | Confidence |
|----------|----------|--------|------------|
| 5 parallel API fetches | Source code | `PerformanceTrendsView.tsx:169-183` | CONFIRMED |
| Velocity buckets by resolution_date | Source code | `trends.ts:102-103` | CONFIRMED |
| Quality buckets by created_date | Source code | `trends.ts:127-128` | CONFIRMED |
| Quality items capped at 500 | Source code | `trends.ts:76,161` | CONFIRMED |
| Person tables capped at 100 | Source code | `jira/route.ts:94`, `scmPersonTrends.ts:188` | CONFIRMED |
| Department filter only for unrestricted | Source + UI | `meta/route.ts:27`, view:250 | CONFIRMED |
| Exclude bots defaults true | Source code | `PerformanceTrendsView.tsx:70` | CONFIRMED |
| Default granularity=week in UI | Source code | `PerformanceTrendsView.tsx:67` | CONFIRMED |
| Main trends default granularity=month | Source code | `trends/route.ts:37` | CONFIRMED |
| No URL sync | Source code (no router.replace) | `PerformanceTrendsView.tsx` | CONFIRMED |

---

## 24. Known Unknowns

- `ListModal` component internals not investigated in detail. **INFERRED** standard modal with title, subtitle, close, children.
- `SyncAgeChip` internals not investigated. **INFERRED** displays sync age with loading state.
- `isBotActor` logic not fully investigated. **INFERRED** checks login against known bot patterns.
- `fetchConfluencePersonBuckets` internals (CQL queries, pagination) not investigated. **INFERRED** fetches via Confluence REST API with account ID filtering.
- `InfoTip` component internals. **INFERRED** click/hover popover with children content.
- `DeltaPill` color coding thresholds. **INFERRED** from dashboard usage.

---

## 25. Implementation Contract

### MUST
- Preserve 4-section layout: Confluence → Jira → Defects/Bugs → GitHub.
- Preserve `buildTrends` velocity (resolution_date bucketing) and quality (created_date bucketing) logic exactly.
- Preserve `metricFromBuckets` delta calculation with clamping.
- Preserve department filter only for unrestricted actors.
- Preserve all 5 API routes with same auth/scope/caching patterns.
- Preserve quality items cap at 500 and person tables cap at 100.
- Preserve parallel fetching of all data sources.
- Preserve empty/loading/error states per section.
- Preserve Confluence enabled/configured pre-checks.

### SHOULD
- Preserve section card layout and component hierarchy.
- Preserve `TrendChart` SVG dimensions and scaling.
- Preserve `PersonTrendTable` sparkline + delta format.
- Preserve drill-down modal patterns.

### MAY
- Internal code organization may differ.
- Equivalent chart rendering acceptable if visual parity maintained.

---

## 26. Instructions for the Rebuilding AI

1. Read this entire specification.
2. Implement all 5 API routes with correct auth/scope/caching.
3. Implement `buildTrends` with exact velocity + quality bucketing rules.
4. Implement `buildJiraPersonThroughput` and `buildScmPersonTrends`.
5. Implement `metricFromBuckets` with correct delta/spark calculation.
6. Implement `PerformanceTrendsView` with parallel fetching and 4 sections.
7. Implement `TrendChart` (inline SVG bar chart) and `PersonTrendTable`.
8. Implement department filter with meta endpoint.
9. Implement drill-down modals for quality items and Confluence pages.
10. Add tests covering all calculation logic.
11. Validate against MUST contract.

---

## 27. Final Reconstruction Checklist

- [ ] Route implemented
- [ ] Authentication + authorization implemented
- [ ] 5 API routes implemented
- [ ] Dependency graph documented
- [ ] `buildTrends` implemented (velocity + quality)
- [ ] `buildJiraPersonThroughput` implemented
- [ ] `buildScmPersonTrends` implemented
- [ ] `metricFromBuckets` implemented
- [ ] Bucket key/label logic implemented
- [ ] Previous window calculation implemented
- [ ] Department filter implemented
- [ ] Bot exclusion implemented
- [ ] TrendChart (SVG bar chart) implemented
- [ ] PersonTrendTable (sparkline + delta) implemented
- [ ] Quality drill-down modal implemented
- [ ] Confluence drill-down modal implemented
- [ ] Confluence enabled/configured checks implemented
- [ ] Per-section loading/error/empty states implemented
- [ ] Responsive behavior implemented
- [ ] Accessibility implemented
- [ ] Caching strategy implemented
- [ ] Tests implemented
- [ ] Edge cases covered
