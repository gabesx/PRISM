# `/performance/workload` Reverse-Engineering Reconstruction Specification

Document status: **Source-of-truth reconstruction spec**  
Route under analysis: **`/performance/workload`**  
Evidence basis: repository source code (server page, client view, API route, helpers, schema, tests)  
Confidence model:
- **CONFIRMED**: directly evidenced in code/tests.
- **INFERRED**: very likely from surrounding implementation but not explicitly documented.
- **UNKNOWN**: cannot be confirmed from current code.

---

## 1. Core Objective

Reproduce the current `/performance/workload` page behavior exactly: permission-guarded engineering workload/capacity analytics over Jira issues, including:
- date-range-driven data retrieval,
- squad/project lock behavior (AND semantics),
- WIP matrix and chart behavior,
- person-level workload table and admin-only utilization visibility,
- loading/error/empty-state behavior,
- URL-synced filters and quick presets.

This page is not a generic dashboard; it is a scoped operational capacity view tied to Jira-based throughput classification and the same classification rules used by Team Performance.

---

## 2. Documentation Philosophy

This specification describes **actual implementation behavior**, including awkward or non-ideal details:
- No redesign.
- No abstraction cleanup.
- No alternative UX suggestions.
- Includes implementation quirks (e.g., lock semantics, optimistic URL/filter sync model, chart suppression when both lock axes are selected).

---

## 3. Evidence-Based Documentation

Primary evidence files:
- `src/app/(authenticated)/performance/workload/page.tsx`
- `src/components/performance/WorkloadView.tsx`
- `src/app/api/performance/workload/route.ts`
- `src/lib/performance/workload.ts`
- `src/lib/performance/workload.test.ts`
- Supporting dependencies:
  - `src/lib/performance/dateRange.ts`
  - `src/lib/performance/actor.ts`
  - `src/lib/performance/issues.ts`
  - `src/lib/performance/team.ts`
  - `src/lib/performance/dates.ts`
  - `src/lib/performance/cache.ts`
  - `src/lib/nav.ts`
  - `src/lib/auth.ts`
  - `src/app/(authenticated)/layout.tsx`
  - `src/proxy.ts`
  - `prisma/schema.prisma`

Where behavior is not directly visible, this spec marks it as `INFERRED` or `UNKNOWN`.

---

## 4. Page Overview

### Route
- **Canonical UI route:** `/performance/workload`
- **Primary data API route:** `/api/performance/workload`

### Purpose
Expose engineering capacity and in-progress workload by:
1. Aggregating Jira issue SP (effective SP) into squad×project matrices.
2. Showing lockable WIP distributions.
3. Showing people-level completion vs expected points and WIP load.
4. Surfacing over/under-capacity signals to admins.

### Primary Users
- Roles allowed to open page: `admin`, `manager`, `supervisor` (**CONFIRMED**, `canViewEngineeringSections`).
- Requires `access_performance` permission at shell/API level (**CONFIRMED**).
- Behavior differences:
  - `admin`: sees utilization metrics and related tiles/columns.
  - non-admin manager/supervisor: utilization values are redacted/null in API and hidden in UI.

### Entry Points
- Direct URL: `/performance/workload`.
- Navigation item in Engineering group labeled “Workload” (`buildNav`).
- Authentication shell may redirect unauthenticated users to `/login`.

### Dependencies (major)
- Next.js App Router (server and client components).
- Prisma (Jira and roster data).
- app settings/config layer (`getPerfConfig`, settings-driven classification).
- caching layer (`cached` memory/redis).
- permission/auth stack (`getCurrentUser`, permissions, proxy session middleware).

---

## 5. Complete UI Inventory

Parent page component chain:
- `PerformanceWorkloadPage` (server) → `WorkloadView` (client).

Visible UI elements in `WorkloadView`:

1. **Header card**
   - Label: “Engineering capacity”
   - Title: “Workload”
   - Description text explaining Jira load and relation to Team Performance/Dashboard.
   - Date pill showing `start_date → end_date|today`.
   - Refresh button (`⟳ Refresh`) triggers API with `refresh=true`.

2. **Filters card**
   - Squad `<select>` (`All squads` + API options).
   - Jira project `<select>` (`All projects` + API options).
   - Start date input (`type=date`, required logically).
   - End date input (`type=date`, optional).
   - Quick range segmented buttons: Semester / Month / 30 days / 2 weeks / 7 days.
   - Apply filters button; disabled unless draft differs from applied.
   - Dirty warning text: “Filter changes not applied yet”.
   - Lock summary sentence: “Locked to ...”
   - Conditional amber warning block when project lock set (utilization remains person-level).

3. **Error surface**
   - Inline card with red text if API/network failure.

4. **Empty-state surface**
   - Inline centered card message keyed by `meta.empty_reason`.

5. **Stats tiles**
   - Admin-only tiles:
     - People over capacity
     - People under capacity
     - Avg utilization (people)
   - Everyone:
     - WIP SP and WIP issue count

6. **Chart or locked-cell summary**
   - If both squad+project locked:
     - green summary panel for single cell lock.
   - Else:
     - slice toggle buttons: By squad / By project
     - inline SVG grouped bar chart (`GroupedBars`)
     - legend and axis labels.

7. **WIP matrix table**
   - rows: squads
   - columns: projects
   - values: WIP SP per cell, clickable to lock (squad, project).
   - row total column.
   - zero-values visually muted.
   - table-level empty row text if no squads visible.

8. **Utilization mix / Needs a conversation**
   - Conditionally shown if admin OR at least one “needs conversation” person.
   - Admin utilization mix: horizontal stacked bar and counts.
   - Needs conversation table:
     - person link to `/performance/people/{userId}`
     - squad, project, WIP issues/SP.

9. **People table card**
   - header and bucket chips:
     - always: All, High WIP
     - admin only: Over, Under
   - sortable columns via clickable headers:
     - Person, Squad, Primary project, (admin Util %), Done/expected SP, WIP issues, WIP SP.
   - row tone highlights for over/under utilization.
   - person links to `/performance/people/{userId}`.
   - empty bucket message: “No people match this filter.”
   - footer note on primary project vs matrix project treatment.

Accessibility specifics are in section 20.

---

## 6. Visual Layout Specification

**Container/layout**
- Root: `max-w-[1280px] mx-auto px-4 py-4 space-y-4`.
- Card pattern: mostly `bg-white rounded-xl shadow-sm` with varying paddings.
- Background from authenticated shell: `bg-slate-100`.

**Grid/ordering**
1. Header card
2. Filters card
3. Error or Empty card (conditional)
4. Main content:
   - Stats tiles grid (`sm`/`lg` breakpoints vary by admin)
   - Chart/lock summary card
   - WIP matrix card
   - Utilization mix + needs-conversation section
   - People card

**Responsive behavior (evident classes)**
- Filter fields: `sm:grid-cols-2`, `lg:grid-cols-4`.
- Stats grid:
  - admin: `sm:grid-cols-2 lg:grid-cols-4`
  - non-admin: `sm:grid-cols-2`
- Mixed section: sometimes `lg:grid-cols-2`.
- Tables/charts use `overflow-x-auto` and SVG min width to preserve readability.

Any unlisted spacing/typography is directly controlled by Tailwind classes in `WorkloadView.tsx`.

---

## 7. Component Architecture

```text
PerformanceWorkloadPage (server)
└── WorkloadView (client)
    ├── Header card
    ├── Filters card
    ├── Error card (conditional)
    ├── Empty-state card (conditional)
    ├── Stats tiles
    ├── Chart area
    │   ├── lock summary panel (bothLocked)
    │   └── GroupedBars (squad or project slice)
    ├── WIP matrix table
    ├── Utilization/needs-conversation section (conditional)
    └── People table card
```

### Server page (`page.tsx`)
- Responsibility:
  - authenticate,
  - role gate,
  - compute default semester start with stale-data fallback via Jira latest dates,
  - pass `defaultStartDate` + `isAdmin`.
- Data dependencies: `jiraTableHistory`, `jiraIssue`.

### API route (`route.ts`)
- Responsibility:
  - auth/permission gate,
  - date and lock parsing,
  - load actor context and scoped users,
  - load/build cached workload structures,
  - apply post-cache lock/filter logic,
  - derive stats/charts/people payload,
  - redact utilization for non-admins,
  - emit empty reason and cache metadata.

### Helper service modules
- `workload.ts`:
  - matrix build helpers, lock filtering, person-lock membership.
- `team.ts`:
  - `buildTeamRows` (person workload/utilization/calculated fields).
- `issues.ts`:
  - issue loading and status/effective SP classification.
- `dates.ts`:
  - expected points, working-day calculations, semester defaults.
- `cache.ts`:
  - read-through cache memory/redis.

---

## 8. Data Flow

1. **User opens `/performance/workload`**
2. **Server page** checks current user and role.
3. Server page computes default start date from latest local Jira history/issue timestamps.
4. Server renders `WorkloadView(defaultStartDate, isAdmin)`.
5. Client initializes applied + draft filter state from URL query (or defaults).
6. `useEffect` triggers `load()` fetch to `/api/performance/workload`.
7. API authenticates and authorizes user.
8. API parses date range (`start_date` required, `end_date` optional).
9. API resolves actor context:
   - settings/config,
   - roster-overlay jira users,
   - visibility scope.
10. API attempts cached unfiltered build keyed by scope+range.
11. Cache miss build:
    - load issues by mode,
    - derive matrix inputs and matrices,
    - derive team rows/peopleFull and filter options.
12. API applies lock filters post-cache.
13. API computes stats/charts/people payload; redacts non-admin utilization.
14. API returns JSON with data + meta.
15. Client renders cards/tables/charts.
16. User interactions (apply filters, presets, refresh, cell clicks, sort, bucket) update state and may trigger reload.

---

## 9. API Specification

### Endpoint
- **Method:** `GET`
- **URL:** `/api/performance/workload`
- **Purpose:** return lock-aware workload payload for date range and visibility scope.

### Authentication/Authorization
- Requires valid authenticated session.
- Requires permission `access_performance`.
- Requires role allowed by `canViewEngineeringSections` (`admin|manager|supervisor`).
- Failure response: `403 { success:false, message:"Forbidden." }`.

### Request Parameters
- `start_date` (required, `YYYY-MM-DD`)
- `end_date` (optional, `YYYY-MM-DD`, must be >= `start_date`)
- `squad` (optional; omitted/empty/`all` => no squad lock)
- `project` (optional; omitted/empty/`all` => no project lock)
- `refresh=true` (optional bypass cache refresh)

Validation:
- invalid/missing start → `422` with message `` `start_date` is required (Y-m-d). ``
- invalid end or end < start → `422` with message `` `end_date` must be Y-m-d and ≥ start_date. ``

### Response Shape (success)
```json
{
  "success": true,
  "role": "ADMIN|SUPERVISOR|MANAGER",
  "show_admin_columns": true,
  "period": {
    "start_date": "YYYY-MM-DD",
    "end_date": "YYYY-MM-DD",
    "working_days": 0,
    "data_coverage": {
      "mode": "live_jira|jira_table_history|database",
      "latest_created_date": "YYYY-MM-DD|null",
      "suggested_start_date": "YYYY-MM-DD|null"
    }
  },
  "lock": { "squad": "string|null", "project": "string|null" },
  "stats": {
    "people_over": 0,
    "people_under": 0,
    "people_on_track": 0,
    "avg_utilization_pct": 0,
    "wip_sp": 0,
    "wip_issues": 0
  },
  "matrix": {
    "squads": ["..."],
    "projects": ["..."],
    "cells": [{ "squad":"", "project":"", "points":0, "issueCount":0 }]
  },
  "charts": {
    "by_squad": [{ "squad":"", "expected":0, "completed":0, "wip":0 }],
    "by_project": [{ "project":"", "completed":0, "wip":0 }]
  },
  "people": [
    {
      "userId": 0, "name":"", "squad":"", "primaryProject":"string|null",
      "utilizationStatus":"UNDER_UTILIZED|AS_EXPECTED|OVER_UTILIZED|UNKNOWN|null",
      "utilizationRatio":0, "expectedPoints":0, "completedPoint":0, "wipIssues":0, "wipSp":0
    }
  ],
  "filter_options": { "squads":["..."], "projects":["..."] },
  "meta": { "empty_reason":"string|null" },
  "visibility":"string",
  "cache": { "store":"memory|redis", "version":0 },
  "timestamp":"ISO8601"
}
```

### Error Responses
- `403 Forbidden`
- `422 Input validation`
- `500 Failed to load workload data. Please try again.`

Client behavior:
- non-OK or `success:false` => error card.
- thrown fetch/network error => “Network error. Please try again.”

Retry behavior:
- manual only through Refresh button or changing filters (no auto retry loop).

Logging behavior:
- server logs: `console.error("Performance workload failed:", error)`.

---

## 10. Database / Data Model

Core entities used:

1. **`jira_table_history`** (`JiraTableHistory`)
   - Used to detect newest synced created date on server page.
   - Potential source mode for issues loading.

2. **`jira_issues`** (`JiraIssue`)
   - Used to detect newest issue date on server page fallback.
   - Potential source mode for issues loading (`database` mode).
   - Key fields: assignee/tester/project/status/story points/created/updated/resolution dates, `deleted_at`.

3. **`jira_users`** (`JiraUser`) (via `loadJiraUsers`)
   - Active, non-deleted users for person dimension.

4. **`squad_roster_members`** (`SquadRosterMember`)
   - Used via actor/roster context to overlay tribe/squad/division profile and visibility logic.

5. **`settings`** (`Setting`)
   - Performance config and cache version dependencies.

Important index/constraints (relevant):
- `jira_issues`: indexed on `created_date`, `updated_date/resolution_date`, assignee/status, reporter.
- soft-delete pattern: many reads filter `deletedAt: null`.

Raw SQL specifics for workload route itself: **not directly present** (workload route composes helpers and ORM/service abstractions).  
Issue source internals (live JQL/history/db query details) are in `issues.ts` internals; behavior is consumed via `loadIssues`.

---

## 11. Business Logic

### 11.1 Effective Story Points
- Formula: `effectiveSP = max(storyPoint ?? 0, estimatedStoryPoint ?? 0)`
- Used for matrix and person metrics.

### 11.2 Workflow Classification
- `classifyStatus(issue, cfg)` → `done | in_progress | backlog`
- Uses status category IDs/names/patterns + config lists.
- Matrix WIP uses only `in_progress`.
- Completed matrix uses only `done`.

### 11.3 WIP Matrix Build
- Input: issue list already scoped to non-excluded throughput + visible assignees.
- Cell key: `(assignee squad label, issue project label)`.
- Label normalization: null/blank => `"Unassigned"`.
- Sum:
  - `points += effectiveSP`
  - `issueCount += 1`
- Output keeps only non-zero generated cells; API zero-fills cartesian lock view.

### 11.4 Lock Semantics (critical)
- Lock object: `{ squad|null, project|null }`, null means “all”.
- `filterCells`: AND semantics.
- Person inclusion uses `personTouchesLock`:
  - squad lock must match person squad (if set),
  - project lock must exist in person’s `issueProjects` touched list (if set).

### 11.5 Zero Fill on Locked Grid
- After filtering cells, API rebuilds full visible cartesian product of selected squads/projects.
- Missing cells become `{ points:0, issueCount:0 }`.
- Guarantees visible zero cell for locked intersections.

### 11.6 Person/Utilization Aggregates
- Over/under/on-track counts from `lockedPeople.utilizationStatus`.
- Average utilization:
  - use only non-null utilization ratios.
  - mean ratio ×100 rounded to nearest integer (`Math.round`).
- WIP totals:
  - `wip_sp` = sum locked cell points rounded to 2 decimals.
  - `wip_issues` = sum locked cell issueCount.

### 11.7 Chart Aggregations
- By squad:
  - expected = sum `expectedPoints` across locked people in squad.
  - completed = sum `completedPoint` across locked people in squad.
  - wip = sum locked WIP matrix cell points in squad.
- By project:
  - completed from done-classified matrix cells by project.
  - wip from WIP matrix cells by project.

### 11.8 Admin Redaction Rule
- API strips `issueProjects`.
- For non-admin users, each person’s:
  - `utilizationStatus = null`
  - `utilizationRatio = null`
- Also stats fields:
  - `people_over/under/on_track` forced to 0
  - `avg_utilization_pct` forced to null.

### 11.9 Empty Reason Logic
When `build.peopleFull.length === 0`, first matching rule:
1. latest created date exists and `< startDate` → `stale_local_data`
2. no Jira users → `no_jira_users`
3. scoped visibility explicitly empty ids → `scope_empty`
4. scoped ids exist but no current visible users → `scope_no_match`
5. no issues in period → `no_issues_in_period`
6. fallback → `no_activity`

### 11.10 UI-only derived rules
- `needsConversation` list:
  - utilizationStatus over-utilized OR `wipIssues >= 4`.
- Bucket filter:
  - over => over-utilized
  - under => under-utilized
  - wip => `wipIssues >= 4`
  - all => no extra filter
- Both squad+project locked:
  - chart suppressed, replaced with lock summary panel.

---

## 12. Date and Time Logic

- App timezone baseline from `APP_TIMEZONE` env, default `Asia/Jakarta`.
- Date formatting uses `localDateStr` for timezone-consistent day labels.
- API `start_date` required.
- API `end_date` optional; if missing, server resolves to `todayStr()` for computations/response period.
- Working days:
  - weekdays excluding configured Indonesian holidays when enabled.
- Expected points:
  - `expectedSpPerWeek * (workingDays / 5)` rounded 2 decimals.
- Default page start date:
  - current semester start unless latest issue predates current semester, then previous semester fallback.
- Preset logic in UI:
  - semester: server-provided defaultStartDate
  - month: YYYY-MM-01 based on client current date
  - 30/14/7 days: current date minus N days (client local clock via JS Date toISOString slice).

Potential timezone nuance:
- Preset `todayStr` in client uses `new Date().toISOString().slice(0,10)` (UTC-based), while server today uses app timezone. This is **CONFIRMED implementation divergence** and should be preserved.

---

## 13. Filters and User Controls

Filters:
1. `squad` select, default from URL or empty (all).
2. `project` select, default from URL or empty (all).
3. `start` date, default from URL or server defaultStartDate.
4. `end` date, default from URL or empty.

State model:
- Draft values bound to controls.
- Applied values drive fetch and URL.
- “Apply filters” commits draft → applied.
- Preset buttons and matrix cell clicks perform immediate commit.

URL sync:
- `router.replace(pathname?params, {scroll:false})`
- writes `start_date`, optional `end_date`, optional `squad`, optional `project`.
- no hash usage.

Combination behavior:
- Squad and project combine as AND lock.
- Clearing either means “all” on that axis.

Validation:
- API enforces date validity and range ordering.
- Date input attributes (`min`, `max`) provide client-side constraints but API is authoritative.

---

## 14. State Management

Managed with React local state/hooks in `WorkloadView`:
- applied: `start`, `end`, `squadLock`, `projectLock`
- draft: `draftStart`, `draftEnd`, `draftSquad`, `draftProject`
- visualization: `slice` (`squad|project`)
- table filter bucket: `bucket`
- sorting: `{col,dir}`
- fetched payload: `resp`
- loading/error flags
- `abortRef` for in-flight request cancellation

Derived state:
- `filtersDirty`, `lockLabel`, `bothLocked`, `emptyReason`, `needsConversation`, `bucketRows`, `sortedRows`, chart series.

Persistence:
- URL query parameters persist filter state across refresh/direct links.
- non-filter UI state (sort/bucket/slice) does not persist in URL.

Caching:
- Server-side response inputs are cached in `cached()` by logical key + version.

---

## 15. Loading States

- Initial client load sets `loading=true`.
- Fetches start by aborting prior request and creating new AbortController.
- During loading:
  - tables fade via `opacity-50`.
  - refresh button disabled.
  - no dedicated skeleton component.
- Whole page not blocked; layout remains with existing/empty data surfaces.

---

## 16. Empty States

Global empty state (card) when no error and `meta.empty_reason` exists:
- message selected from `EMPTY_MESSAGE` map.

Messages:
- `stale_local_data`: suggest widening range.
- `no_jira_users`: run sync/backfill.
- `scope_empty`: ask admin fix visibility.
- `scope_no_match`: check squad/tribe mappings.
- `no_issues_in_period`: widen range.
- `no_activity`: widen range.
- default fallback: “No data for this period.”

Subsection empties:
- WIP matrix with no squads: “No in-progress work in this lock.”
- People table bucket empty: “No people match this filter.”

---

## 17. Error Handling

### API errors
- Forbidden: 403
- Validation: 422
- Internal: 500 generic message
- Client renders red error card text.

### Network failures / aborted requests
- AbortError is ignored (expected during rapid filter changes).
- Other fetch errors become “Network error. Please try again.”

### Recovery
- User can retry with refresh button or filter re-apply.

### Detection summary flow
`Error -> detect via non-OK or thrown fetch -> setError -> show error card -> user retries manually`.

---

## 18. Permissions and Security

Enforcement layers:
1. **Proxy/session middleware** (`src/proxy.ts`):
   - unauthenticated API requests return 401.
2. **Authenticated layout**:
   - requires `access_performance`; otherwise 403 shell.
3. **Page role gate**:
   - `canViewEngineeringSections` else `notFound()`.
4. **API gate**:
   - user exists, has `access_performance`, and allowed role or 403.

Visibility/data isolation:
- `loadActorContext` resolves visible Jira user IDs.
- Non-admin may have restricted visible IDs.
- All matrix/people data constrained to visible users.

Sensitive data handling:
- API intentionally redacts utilization details for non-admin.
- No secret/env exposure in payload.

---

## 19. Responsive Behavior

Desktop:
- full card widths within 1280 container.
- multi-column grids active.

Tablet/mobile:
- filter and stat grids collapse by breakpoints.
- chart/table sections allow horizontal scrolling (`overflow-x-auto`, `min-w`).
- no explicit mobile-only alternate component; responsive utility classes drive behavior.

---

## 20. Accessibility

Implemented:
- semantic tables with `<thead>/<tbody>`.
- labeled form controls with visible `<label>`.
- sort and control actions use `<button>` elements.
- chart SVG has `role="img"` and `aria-label`.
- sortable headers include `aria-label`.
- keyboard focus ring styling on sortable header buttons.

Not fully implemented / limitations:
- No ARIA sort state attributes (`aria-sort`) (**CONFIRMED absent**).
- Color conveys some status cues (over/under highlighting) with limited non-color redundancy.
- No explicit screen-reader long descriptions for chart data beyond titles.

---

## 21. Performance Characteristics

- One primary API request per committed filter set.
- Request cancellation prevents stale response races.
- Server caches unfiltered build per scope/date, applies lock post-cache (fast lock toggles).
- `refresh=true` bypasses cache.
- Potential heavy operations on cache miss:
  - issue load and transformation,
  - row/matrix construction,
  - lock-stage recomputation.
- Tables/charts render entire returned sets (no pagination/virtualization).
- No lazy-loaded subcomponents.

Potential bottlenecks to preserve/understand:
- large people/project cardinality can increase matrix and table rendering cost.
- lock filtering recomputes arrays on each response but not on every keystroke.

---

## 22. Testing Specification (current + required matrix)

### Existing tests (CONFIRMED)
- `src/lib/performance/workload.test.ts`
  - WIP matrix in-progress summation.
  - Unassigned label normalization.
  - AND lock cell filtering.
  - personTouchesLock behavior.

### Missing direct tests (CONFIRMED gap)
- No dedicated API route tests for `/api/performance/workload`.
- No UI component tests for `WorkloadView`.

### Reconstruction test matrix (must implement)
1. Functional:
   - happy path with unlocked filters.
   - both lock axes set.
   - admin vs non-admin payload differences.
2. Validation:
   - missing/invalid dates.
3. Empty reasons:
   - each empty_reason branch.
4. UI:
   - apply-vs-draft behavior.
   - preset behavior.
   - chart suppression when both locked.
   - sorting and bucket filtering.
5. Permission:
   - role and access permission gates.
6. Regression:
   - zero-fill locked matrix visibility.
   - project lock uses touched projects, not primary project.

---

## 23. User Interaction Flows

### Flow A: Initial page load
1. User opens `/performance/workload`.
2. Server auth/role checks pass.
3. Server computes default start and renders.
4. Client initializes filters from URL/default.
5. Client fetches API.
6. Loading state appears (faded table regions if present).
7. Data returns; tiles/charts/tables render.

### Flow B: Edit filter controls + Apply
1. User changes one/more draft controls.
2. Dirty indicator appears.
3. Apply button enabled.
4. User clicks Apply.
5. applied+draft+URL all sync.
6. Fetch runs with applied values.

### Flow C: Quick preset
1. User clicks preset button.
2. Immediate commit of start/end (end cleared) with current locks.
3. URL replaced and fetch runs.

### Flow D: Matrix cell drill lock
1. User clicks numeric cell in WIP matrix.
2. squad+project locks commit immediately.
3. URL updates.
4. Fetch returns lock-scoped payload.
5. Chart region replaced by green lock summary panel.

### Flow E: Manual refresh
1. User clicks Refresh.
2. API called with `refresh=true`.
3. Cache bypass/rebuild.

### Flow F: People table exploration
1. User toggles bucket chip.
2. In-memory filter updates visible rows.
3. User clicks sortable header to sort asc/desc.
4. User clicks person name to navigate to `/performance/people/{id}`.

---

## 24. URL and Navigation Behavior

- URL path: `/performance/workload`
- Query parameters used: `start_date`, `end_date`, `squad`, `project`.
- Uses `router.replace`, not push:
  - does not add extra history entries for each filter apply in standard way (**INFERRED** from replace semantics).
- On reload/deep link, query restores applied and draft filters.
- No hash fragments used.
- No redirect logic specific to this route beyond auth middleware/guards.

---

## 25. Internationalization

- No i18n framework usage detected for this page.
- Strings are hard-coded English labels/messages.
- Date inputs use HTML date controls and `YYYY-MM-DD` API format.
- Number formatting is basic JS interpolation/rounding; no locale-number formatter.

Status: **No explicit i18n implementation**.

---

## 26. Configuration and Environment Variables

Relevant configuration/env:

1. `APP_TIMEZONE` (optional, default `Asia/Jakarta`)
   - controls server-side local date derivations.

2. Performance settings via settings/config (`getPerfConfig`) including:
   - expected SP/week,
   - holiday usage/list,
   - status classification patterns/categories/IDs,
   - utilization thresholds,
   - cache TTL (`cacheMinutesTeam`),
   - visibility defaults and related options.

3. Cache backend envs (optional):
   - `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN`
   - or `KV_REST_API_URL` / `KV_REST_API_TOKEN`
   - fallback to in-memory cache when absent.

4. Session/auth env:
   - `SESSION_SECRET` required for session verification.

No secret values are surfaced by this page.

---

## 27. Dependencies

- Framework: Next.js App Router.
- Runtime: React client hooks.
- ORM: Prisma.
- Auth/session libs: `jose`, cookie session wrappers (indirectly).
- Cache: Upstash Redis client (`@upstash/redis`) optional.
- Styling: Tailwind utility classes.
- No chart library for this page; uses custom inline SVG chart component.

Internal shared modules:
- auth/permissions (`lib/auth`, `lib/nav`)
- performance domain helpers (`dates`, `issues`, `team`, `actor`, `cache`, `workload`).

---

## 28. File and Repository Structure (relevant)

```text
src/
├── app/
│   ├── (authenticated)/
│   │   ├── layout.tsx
│   │   └── performance/workload/page.tsx
│   └── api/performance/workload/route.ts
├── components/performance/WorkloadView.tsx
├── lib/
│   ├── auth.ts
│   ├── nav.ts
│   ├── performance/
│   │   ├── actor.ts
│   │   ├── cache.ts
│   │   ├── dateRange.ts
│   │   ├── dates.ts
│   │   ├── issues.ts
│   │   ├── team.ts
│   │   └── workload.ts
│   └── db.ts
prisma/schema.prisma
```

---

## 29. Implementation Contract

### MUST
- Preserve route `/performance/workload` and API `/api/performance/workload`.
- Enforce auth + `access_performance` + engineering-role gate.
- Require `start_date`; validate `end_date >= start_date`.
- Keep lock semantics as AND (`squad` + `project`) with null/empty/`all` as unlocked axis.
- Build WIP matrix by **assignee squad × issue project** using **in-progress effective SP**.
- Zero-fill visible lock cartesian grid.
- Keep person lock membership based on touched project set (not only primary project).
- Redact utilization status/ratio and utilization stats for non-admins.
- Preserve empty_reason logic and messages.
- Preserve “both locked => chart hidden, lock summary shown”.
- Preserve draft vs applied filter UX with explicit Apply action.

### SHOULD
- Maintain current card ordering/layout and core labels.
- Maintain URL query synchronization behavior.
- Maintain grouped-bar visual semantics and legend.
- Keep refresh control with cache bypass.

### MAY
- Internal code organization/refactors may change if behavior remains identical.
- Equivalent styling systems are acceptable if visual/interaction parity is retained.

---

## 30. Instructions for the Rebuilding AI

1. Read this full specification first.
2. Implement permission/auth gates before UI/data work.
3. Implement date parsing and lock parsing exactly as defined.
4. Implement workload helper logic (`buildMatrix`, lock filter, touched-project lock matching).
5. Implement API payload shape and admin redaction behavior.
6. Implement client state split (draft vs applied), URL sync, and fetch lifecycle with cancellation.
7. Implement all cards/tables/charts and conditional rendering logic.
8. Implement empty/error/loading surfaces exactly.
9. Implement sorting and bucket filtering in People table.
10. Add tests for helper logic, API route behavior, and key UI interactions.
11. Validate against MUST contract and checklist.

If any part is marked `UNKNOWN`, choose the smallest conservative implementation and explicitly document assumptions in the rebuilt code/docs.

---

## 31. Final Reconstruction Checklist

- [ ] Route implemented
- [ ] Authentication implemented
- [ ] Authorization implemented
- [ ] UI structure implemented
- [ ] Components implemented
- [ ] API integration implemented
- [ ] Database integration implemented
- [ ] Business calculations implemented
- [ ] Filters implemented
- [ ] State management implemented
- [ ] Loading states implemented
- [ ] Empty states implemented
- [ ] Error states implemented
- [ ] Responsive behavior implemented
- [ ] Accessibility implemented
- [ ] Performance considerations addressed
- [ ] Tests implemented
- [ ] Edge cases covered
- [ ] Navigation behavior verified
- [ ] URL behavior verified

---

## 32. Quality Standard

This document is acceptable only if another experienced AI can reproduce a behaviorally equivalent `/performance/workload` implementation without original source access.

Non-negotiable quality principles:
- Favor exactness over brevity.
- Preserve unusual current behavior where present.
- Explicitly mark uncertainty (`UNKNOWN`, `INFERRED`).
- Do not silently invent known behavior.

