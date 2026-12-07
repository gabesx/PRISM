# `/performance/github-dashboard` Reverse-Engineering Specification

Last verified against source: `/workspace` on `main` branch  
Feature scope: **exact current implementation**, not redesign

---

## 1) Core Objective

This document specifies how to rebuild `/performance/github-dashboard` so behavior matches the current app implementation, including:

- access control
- API contracts
- data model dependencies
- calculations and edge handling
- UI composition and interactions
- loading/empty/error behavior
- responsive behavior
- test expectations

All requirements below are evidence-based from source files unless explicitly marked `UNKNOWN`, `INFERRED`, or `ASSUMED`.

---

## 2) Documentation Philosophy

- This is a **reverse-engineering spec**, not a product proposal.
- Preserve current quirks.
- Where implementation is odd, this doc preserves it.
- Unknown internals are explicitly marked.

---

## 3) Evidence Sources

Primary evidence:

- Route page: `src/app/(authenticated)/performance/github-dashboard/page.tsx`
- API route: `src/app/api/performance/dashboard/route.ts`
- API tests: `src/app/api/performance/dashboard/route.test.ts`
- Client page view: `src/components/performance/GithubDashboardView.tsx`
- Dashboard components: `src/components/performance/dashboard/*`
- Payload builder + rules: `src/lib/performance/scmDashboard.ts`
- Query and aggregation orchestration: `src/lib/performance/scmDashboardQuery.ts`
- Visibility scope mapping: `src/lib/performance/scmScope.ts`, `src/lib/performance/visibility.ts`
- Cache behavior: `src/lib/performance/cache.ts`
- Permissions: `src/lib/auth.ts`, `src/lib/nav.ts`, authenticated layout/proxy
- Time/date utils: `src/lib/performance/dates.ts`
- DB schema: `prisma/schema.prisma` (`ScmActivity`, `ScmRepository`, `ScmSyncRun`, `SquadRosterMember`)

---

## 4) Page Overview

### Route

- Page route: `/performance/github-dashboard`
- Data endpoint: `/api/performance/dashboard`

### Purpose

SCM analytics dashboard for engineering leadership. It visualizes:

- merged PR throughput
- commit/issue activity
- review latency and review coverage
- stale PR follow-up queue
- repository distribution
- top contributors and review load
- recent completed/in-progress work samples

### Primary Users / Roles

- Accessible roles: `admin`, `manager`, `supervisor`
- Forbidden even with extra `access_performance` permission if role is plain `user` (explicitly tested)

### Entry Points

- Main engineering nav item `Dashboard` with href `/performance/github-dashboard` (from `buildNav` in `src/lib/nav.ts`)
- Direct URL access also supported

### Dependencies

- Next.js App Router (server page + client component)
- Session auth via cookie (`SESSION_SECRET`), enforced in layout/proxy and API
- Prisma data access
- Tailwind CSS utilities + custom global animation tokens
- `lucide-react` icons
- Optional Upstash Redis cache backend (fallback memory)

---

## 5) Complete UI Inventory

Top-level container (`GithubDashboardView`) contains:

1. **Header area**
   - Title: `Performance Dashboard`
   - Subtitle text: `Engineering team performance from synced SCM and tracker data · synced {label}`
   - Sync chip (amber while loading: “Syncing”; emerald when done: “Live”)

2. **Toolbar (`DashboardToolbar`)**
   - Department pills: `All` + dynamic division list
   - Person dropdown: `All people` + dynamic list of `name (@githubLogin?)`
   - Preset dropdown: `this_month`, `last_month`, `last_30_days`, `custom`
   - Start/end date `<input type="date">`
   - Reset button

3. **Truncation warning banner** (conditional)
   - Shows when `data.truncation.truncated === true`
   - Explains cap, oldest retained date, and delta undercount risk

4. **Coverage warning banner** (conditional)
   - Only when a division is selected and unmapped active authors exist
   - Includes CTA link: `/settings/github-roster`

5. **Error alert** (conditional)
   - Message text only:
     - `"Failed to load dashboard."` on non-OK API response
     - `"Network error."` on fetch failure (non-abort)

6. **Main content sections**
   - `Key metrics` (6 KPI cards)
   - `Trends & activity` (6 cards/charts)
   - `Work summary` (2 task tables)
   - `Analytics` (topic breakdown, contributors, review load)

### KPI cards (`KpiCard`)

- PRs merged
- Commits
- Tasks closed
- Throughput
- Cycle time (d)
- Created

Each shows:

- animated main value
- delta pill (with inverted semantics for cycle)
- absolute diff text
- sparkline
- icon

Clicking a KPI scrolls smoothly to trends section.

### Trends & activity cards

- Activity heatmap
- PR trend chart
- PR cycle time card
- Review health card
- Stale PRs card
- Repository distribution card

### Work summary tables

- Latest completed
- In progress

Each is expandable (`View all`/`Show less`) if >8 rows.

### Analytics cards

- Topic breakdown (selectable chips + drilldown list)
- Top contributors (expand row to see work items)
- Review load (expand reviewer row to see PR list)

### Small UX details

- Sticky toolbar (`top-0`, backdrop blur)
- Skeletons on initial load (when no prior data)
- If loading with existing data: content remains visible but dimmed (`opacity-50`, `pointer-events-none`)
- Most cards have hover elevation transitions

### Keyboard / accessibility notes

- Most interactive items are `<button>` or `<a>` with focus-visible styles.
- Date/person/preset controls have hidden (`sr-only`) labels.
- Some charts use `role="img"` and aria labels.
- `InfoTip` closes on blur (can close while interacting with tooltip content; this is current behavior).

---

## 6) Visual Layout Specification

Evidence from classnames:

- Page background: `bg-slate-50`
- Main width: `max-w-[1536px]`, centered
- Horizontal padding: `px-4` mobile, `sm:px-8`
- Vertical padding: `py-6`
- Main section stack gap: `space-y-10`

Grid layout:

- KPI section: `grid-cols-12`
  - item spans: `col-span-6` (mobile), `sm:col-span-4`, `xl:col-span-2`
- Trends section: `grid-cols-12`, cards `col-span-12 lg:col-span-6`
- Work summary: `grid-cols-12`, cards `col-span-12 xl:col-span-6`
- Bottom analytics: `grid-cols-12`
  - each `col-span-12 md:col-span-6 xl:col-span-4`

Typography highlights:

- Page title: `text-[1.75rem] sm:text-[2rem] font-bold`
- Section labels: uppercase tiny label style (`text-[0.7rem]`)

Responsive behavior:

- Mobile: stacked cards/tables/charts one per row
- Tablet (`md`): analytics becomes 2-column partial
- Desktop (`lg/xl`): trend cards 2-column; KPI 6-up on xl

---

## 7) Component Architecture

```text
PerformanceDashboardPage (server)
└── GithubDashboardView (client)
    ├── Header (inline)
    ├── DashboardToolbar
    ├── TruncationBanner (conditional inline)
    ├── CoverageBanner (conditional inline)
    ├── ErrorBanner (conditional inline)
    ├── KeyMetricsSection
    │   ├── KpiCard (x6) / KpiCardSkeleton
    │   └── Sparkline + AnimatedNumber + DeltaPill
    ├── TrendsAndActivitySection
    │   ├── ActivityHeatmap
    │   ├── TrendChart
    │   ├── PrCycleTimeCard
    │   ├── ReviewHealthCard
    │   ├── StalePrs
    │   └── RepositoryDistribution
    ├── WorkSummarySection
    │   ├── TaskSummaryTable (Latest completed)
    │   └── TaskSummaryTable (In progress)
    └── AnalyticsSection
        ├── TopicBreakdown
        ├── TopContributors
        └── ReviewLoad
```

Server-side data entry:

- `PerformanceDashboardPage` only calculates `defaultStartDate` from latest `scmActivity.occurredAt`
- actual dashboard data is loaded client-side via API

---

## 8) Data Flow

```text
User visits /performance/github-dashboard
→ Next.js server page checks auth + role
→ renders GithubDashboardView(defaultStartDate)
→ client initializes preset/date/filter state
→ useEffect fetches /api/performance/dashboard?start_date&end_date[&division][&person_id]
→ API validates auth + role + dates
→ API loads actor context (visibility + config)
→ API reads cached payload or computes
   → loadScmDashboard (query layer)
      → Prisma reads scm activities, roster, sync run, open PRs
      → SQL aggregate commits per day
      → apply visibility scope + filters
      → compute metrics and derived sections
→ API returns payload + cache metadata
→ client stores payload, renders sections/cards/tables
```

---

## 9) API Specification

### Endpoint

- `GET /api/performance/dashboard`

### Auth / Authorization

- Requires authenticated user
- Requires `hasPermission(user, "access_performance")`
- Requires `canViewEngineeringSections(user.role)` (admin/manager/supervisor)
- Otherwise `403 { success:false, message:"Forbidden." }`

### Query params

- `start_date` (optional)
- `end_date` (optional)
- `division` (optional string; trimmed, empty→null)
- `person_id` (optional; integer > 0 or null)
- `refresh` (optional; `"true"` forces cache bypass)

### Date behavior

- If `end_date` absent/empty: fallback = `new Date().toISOString()`
- If `start_date` absent/empty: fallback = `end - 27 days` (inclusive trailing 28-day window)
- If present but invalid date: 422
  - `{"success":false,"message":"`end_date` is not a date."}`
  - `{"success":false,"message":"`start_date` is not a date."}`
- If `start > end`: 422 with message `` `start_date` must be <= `end_date`. ``

### Success response

JSON:

- `success: true`
- spreads `ScmDashboardPayload`
- `refreshed: boolean` (from cache layer)
- `cache: { store: "memory" | "redis", version: number }`

`ScmDashboardPayload` fields (exact from types):

- `period`, `previous_period` (ISO strings)
- `sync: { at, label }`
- `filters: { divisions, people, division, person_id }`
- `cards[]`
- `pr_cycle_time`
- `tasks_done[]`
- `tasks_in_progress[]`
- `unmapped_authors`
- `review_health`
- `review_load[]`
- `repo_distribution[]`
- `contributors[]`
- `topics[]`
- `stale_prs[]`
- `stale_pr_threshold_days`
- optional `truncation`

### Error handling

- 403 as above for auth/role failures
- 422 for invalid date inputs
- no custom retry in client; user action required (change input / reload)

---

## 10) Database / Data Model

Relevant models (Prisma schema):

1. `ScmActivity`
   - Core event table for PR/MR/commit/issue/comment
   - Used for main window and previous period calculations
   - Relevant columns:
     - `kind`, `state`, `title`, `url`
     - `authorEmail`, `authorName`, `authorHandle`
     - `occurredAt`
     - `metadata` JSON string
     - relation `repositoryId -> ScmRepository`

2. `ScmRepository`
   - Repository metadata (`fullName`, `provider`, etc.)
   - Used mainly for source labels and repo distribution

3. `ScmSyncRun`
   - Last successful sync timestamp (`finishedAt`) for freshness label

4. `SquadRosterMember`
   - Maps people/division/githubLogin/person IDs for filtering and scope

5. `Setting`
   - Used indirectly in dashboard path:
     - `scm.stale_pr_days`
     - cache version (`performance.cache_version`)
     - other performance config via actor context

### Query characteristics

- Large read capped (`SCM_ROW_CAP`, open PR cap separate) and truncation reported
- Commit counts are SQL-aggregated by day (`$queryRaw`) instead of loading commit rows
- Open PRs queried separately independent of date range for stale PR panel

---

## 11) Business Logic (Calculations)

### 11.1 Previous period

- `previousPeriod(start,end)`:
  - `spanMs = end - start`
  - `prevEnd = start - 1ms`
  - `prevStart = prevEnd - spanMs`

### 11.2 Metric cards

Current period metrics:

- `prs_merged`: count PR/MR rows with `state==="merged"` and `occurredAt` in range
- `commits`: daily sum from pre-aggregated commit map in range
- `tasks_closed`: count issue rows with `state==="closed"` in range
- `throughput = prs_merged + tasks_closed`
- `cycle_days = round1(median(hours(opened→merged))/24)` where opened from `metadata.created_at`
- `created`: count PR/issue rows whose `metadata.created_at` falls in range

Sparkline:

- one value per UTC day in selected range
- missing day => `0`

Percent delta:

- `((current - previous) / previous) * 100`
- rounded to 1 decimal
- capped to [-999, 999]
- if `previous === 0 or <0.1`:
  - return `0` only when both current and previous are 0
  - otherwise return `null`

### 11.3 PR cycle stages

For merged PRs with valid `created_at`, `first_review_at`, and merged date:

- `open_to_first_review_hours = median((first_review_at - created_at)/h)`
- `first_review_to_merge_hours = median((merged_at - first_review_at)/h)`
- negative durations discarded
- displayed rounded 1 decimal
- change pct computed from raw medians; null when either missing/too tiny denominator via same `percentChange`

### 11.4 Review health

- `mergedCur`: merged PRs in current period
- `reviewedCur`: mergedCur with valid `first_review_at`
- `coverage_pct = reviewedCur / mergedCur * 100` else null if no merges
- `unreviewed = mergedCur - reviewedCur`
- `unreviewed_pct = 100 - coverage_pct` when coverage exists
- prior equivalents for comparison
- `coverage_pts_change = coverageCur - coveragePrev` (percentage points), round1
- `unreviewed_items`: first 100 merged-without-review items

### 11.5 Review load

- Parse distinct reviewer logins from `metadata.reviewers` per PR/MR in period
- Per PR, reviewer counted once (dedupe within PR)
- Counts reviewer workload as number of distinct reviewed PRs
- Reviewer display:
  - mapped roster name if found
  - else `@login`
- filtered by selected person/division on reviewer mapping

### 11.6 Repository distribution

- Over full “work item universe” (done + in progress):
  - `done`: merged PR/MR + closed issues in current range
  - `in progress`: open PR/MR + opened issues (no date gate at this stage for this derived universe)
- key = `repository.fullName` fallback provider
- value = count

### 11.7 Contributors

- key name: `authorName || authorHandle || authorEmail || "Unknown"`
- counts done/inProgress/total from same work item universe
- includes capped drilldown item list (cap 100)

### 11.8 Topic extraction

- Tokenization: lowercase split by `[^a-z0-9]+`
- Ignore words:
  - length < 4
  - stop words: `the,and,for,with,from,into,this,that,task,issue`
  - duplicates within same title
- Count across work item universe
- keep top 10 by count
- include capped drilldown item list (cap 100)

### 11.9 Task tables

- `tasks_done`:
  - merged PR/MR + closed issues in range
  - sorted latest `occurredAt` desc
  - top 20
- `tasks_in_progress`:
  - open PR/MR + opened issues
  - then filtered to `occurredAt` in selected range
  - sorted latest `occurredAt` desc
  - top 20

### 11.10 Stale PRs

- Source = separate open-PR fetch (not date-range rows)
- candidate: kind in `pr|mr`, state open, matches roster filter
- requires valid `metadata.created_at`
- `ageDays = floor((now - created_at)/day)`
- include if `ageDays >= staleThreshold` (`scm.stale_pr_days` default 3)
- sort age desc
- no cap
- `reviewed` determined by `metadata.first_review_at` presence

---

## 12) Date & Time Logic

- API parsing uses JS Date; returns ISO timestamps in response
- Client date controls are `YYYY-MM-DD` strings
- Presets computed on client in UTC-like date string handling (`toISOString().slice(0,10)`)
- Default initial preset in client: `this_month` (NOT server `defaultStartDate`)
- Server page still passes `defaultStartDate`, but client initial start uses preset start when available
- Start/end are inclusive in period metrics
- Previous period is immediately adjacent interval of equal millisecond duration
- Sync label uses `syncAgeLabel` utility (`Xd ago`, `Xh ago`, `Xm ago`, or `No sync yet`)
- Timezone semantics:
  - some utilities use app timezone `APP_TIMEZONE` in shared libs
  - dashboard-specific computations mostly rely on UTC timestamps from `Date`/ISO
  - this mixed behavior is current implementation

---

## 13) Filters and User Controls

### Division pills

- Source: `payload.filters.divisions`
- Default: All (empty string)
- On select: set division; if non-empty also clear person filter
- Affects API query param `division`

### Person dropdown

- Source: `payload.filters.people`
- Contains name and optional github login
- Default: All people (empty string)
- Affects API query `person_id`

### Date preset

- Values: this_month, last_month, last_30_days, custom
- Selecting non-custom mutates start/end immediately
- Editing date inputs sets preset to custom

### Date inputs

- Native date input
- Update `start` / `end` directly
- Trigger reload via effect

### Reset

- Clears division and person
- applies `this_month` preset

### KPI card click

- scrolls to trends section

---

## 14) State Management

In `GithubDashboardView`:

- `preset: DatePreset` initial `this_month`
- `start,end` initial from `presetRange("this_month")`
- `division` empty
- `personId` empty
- `loading` true initially
- `data: ApiPayload | null`
- `error: string | null`
- `chartsRef` for scroll target

Derived:

- `peopleOptions`, `divisions`, `cards`, `prCard`
- `syncLabel`
- `coverage` warning object

State owner: local React state only.  
No React Query/SWR; manual fetch + effect + AbortController.

---

## 15) Loading States

- Initial load:
  - `loading=true`, `data=null`
  - skeletons shown for KPI/charts
- Reload with existing data:
  - old data still visible
  - overlay effect: reduced opacity + pointer-events none
  - sync label `Updating…`
- No global blocking spinner beyond per-section skeleton and status chip

---

## 16) Empty States

Examples:

- Trend chart missing card: “No trend data”
- Activity no data: “No activity yet”
- Review health no merged PRs: “No merged PRs”
- Task table empty:
  - completed: “No completed work”
  - in progress: “Nothing in flight”
- Repo distribution empty: “No repositories”
- Topics empty: “No topics detected”
- Contributors empty: “No contributors yet”
- Review load empty: “No reviews captured”
- Stale PRs empty: “Nothing stale”

Permission-denied scenarios:

- API returns 403 JSON
- Page route for unauthorized leadership role uses `notFound()` from server page

---

## 17) Error Handling

### API-level

- 403 forbidden conditions
- 422 invalid date conditions

### Client-level

- Non-OK or `payload.success` false → `error="Failed to load dashboard."`
- fetch exception (non-abort) → `error="Network error."`
- abort errors suppressed

No retry/backoff built in.

---

## 18) Permissions & Security

Defense layers:

1. Proxy/layout login gate for authenticated app area
2. Server page role gate (`canViewEngineeringSections`)
3. API gate:
   - `hasPermission(access_performance)`
   - role gate (`canViewEngineeringSections`)
4. Data scope enforcement:
   - actor context visibility
   - SCM scope conversion to visible GitHub logins
   - filtered rows + commit SQL + open PRs all respect scope

Important tested behavior:

- user role with extra `access_performance` still 403s dashboard API
- empty scope returns empty dashboard (fail-closed)

---

## 19) Responsive Behavior

- Mobile:
  - everything single-column
  - KPI 2 per row
- `sm`:
  - KPI 3 per row
- `lg`:
  - trend cards 2-column
- `xl`:
  - KPI 6 per row
  - work summary split 2 columns
  - analytics split 3 columns

Some panels are horizontally scrollable (`ActivityHeatmap` min width, tables, lists).

---

## 20) Accessibility

Implemented:

- many controls use semantic button/select/input
- sr-only labels for unlabeled selects/dates
- `aria-live` for sync status chip
- `aria-busy` on main content during refresh
- focus-visible ring styles

Gaps / caveats:

- Chart semantics are partial; mostly visual with limited alt/aria context
- `InfoTip` blur-close behavior can be fragile for keyboard tooltip interaction
- no dedicated skip links or landmark complexity beyond sections

---

## 21) Performance Characteristics

- API caches payload via read-through cache (`cached`)
  - key includes visibility scope + date range + filters
  - backend store redis if configured, else memory
- Commit rows are SQL-grouped by day, reducing payload/load
- Non-commit activity rows capped at `SCM_ROW_CAP`; open PR list separately capped
- UI rendering can be heavy but mostly bounded by server caps
- Sparkline smoothing is lightweight
- Potential bottleneck:
  - very wide windows can trigger truncation; deltas become understated

---

## 22) Testing Specification (Current + Recommended Matrix)

Existing tests already cover:

- API access/role gates
- default date behavior (missing start => trailing 28d)
- invalid date 422
- scope wiring to rows/dropdowns/commit SQL
- metric calculations (`scmDashboard.test.ts`)

Recommended reconstruction matrix:

1. Functional
   - initial load with this_month
   - division filter and person filter combinations
   - reset behavior
   - KPI click scroll behavior
2. Boundary
   - empty periods
   - no merged PRs
   - no reviewers
   - previous period denominator near zero
3. API
   - 403 unauth/auth mismatch
   - 422 invalid inputs
   - truncation payload behavior
4. Business formulas
   - percent caps ±999
   - median computations
   - stage negative-duration rejection
   - stale PR age thresholds
5. Scope
   - unrestricted vs restricted vs empty visibility scope
6. UI states
   - initial skeleton
   - refresh dim-with-data
   - empty cards/tables
   - warning banners

---

## 23) User Interaction Flows

### Initial open

1. User opens `/performance/github-dashboard`
2. Server page checks user and role
3. Client mounts with preset `this_month`
4. Fetch starts to API with start/end
5. Skeleton + syncing chip shown
6. Payload returns
7. Cards/charts/tables render

### Change filter

1. User selects division/person/date preset
2. Local state updates
3. Effect aborts prior request if in-flight
4. New API request sent
5. If prior data exists, page dims while refreshing
6. New payload replaces old data

### Click KPI

1. User clicks KPI card
2. Smooth scroll to trends section

### Expand drilldown

1. User clicks row/chip in analytics panel
2. local expanded state toggles
3. details list shown/hidden

---

## 24) URL and Navigation Behavior

- Page URL itself does **not** sync current filter state into browser URL.
- API query params are internal fetch queries only.
- Refresh/back/forward:
  - page state resets to defaults on full reload
  - no persisted URL query on client page route
- Direct linkability is at API design level (missing dates allowed), not UI URL state.

---

## 25) Internationalization

- No i18n framework observed for this page.
- Strings are hard-coded English.
- Number/date formatting uses browser locale in some client helpers (`toLocaleDateString(undefined, ...)`), resulting in locale-dependent display for some labels.

---

## 26) Configuration and Environment Variables

Relevant:

- `SESSION_SECRET` (auth/session verification)
- `APP_TIMEZONE` (used by shared date helpers; default Asia/Jakarta)
- `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` (or `KV_REST_API_*`) for shared cache

Settings-table keys used:

- `scm.stale_pr_days` (stale PR threshold)
- cache version key (`performance.cache_version`) used indirectly via cache helper
- actor performance config (including cache TTL) via actor context

---

## 27) Dependencies Inventory

- Framework: `next` (App Router)
- UI: React + Tailwind CSS + `lucide-react`
- Data access: Prisma
- Cache: `@upstash/redis` optional
- Testing: Vitest
- Internal libs:
  - auth, nav, actor/scoping, cache, date utils, payload builder/query modules

---

## 28) File and Repository Structure

```text
src/
├── app/
│   ├── (authenticated)/performance/github-dashboard/page.tsx
│   └── api/performance/dashboard/route.ts
├── components/performance/
│   ├── GithubDashboardView.tsx
│   └── dashboard/
│       ├── DashboardToolbar.tsx
│       ├── KpiCard.tsx
│       ├── AnalyticsPanels.tsx
│       ├── PrCycleTimeCard.tsx
│       ├── ReviewHealthCard.tsx
│       ├── TaskSummaryTable.tsx
│       ├── Sparkline.tsx
│       ├── AnimatedNumber.tsx
│       ├── ui.tsx
│       └── types.ts
├── lib/performance/
│   ├── scmDashboardQuery.ts
│   ├── scmDashboard.ts
│   ├── scmScope.ts
│   ├── scmRowCap.ts
│   ├── actor.ts
│   ├── visibility.ts
│   ├── cache.ts
│   └── dates.ts
└── lib/{auth.ts,nav.ts}
```

---

## 29) Implementation Contract

### MUST

- Enforce route+API access for leadership roles only (admin/manager/supervisor).
- Keep dashboard API date behavior: optional dates with trailing-28 fallback, invalid provided dates => 422.
- Preserve visibility scope pipeline into:
  - row filtering
  - people dropdown
  - commit SQL aggregation
  - stale PR list
- Preserve metric formulas and edge handling:
  - percent delta null/0 rules
  - median-based cycle computations
  - stale PR age floor via setting
- Preserve section structure and conditional warning banners.
- Preserve loading model (skeleton initial, dim-on-refresh with prior data).

### SHOULD

- Preserve current component hierarchy and card ordering.
- Preserve textual messages/copy for empty/error/warnings.
- Preserve truncation warning semantics.
- Preserve no-URL-sync filter behavior.

### MAY

- Use equivalent internal abstractions/hooks as long as output and behavior remain identical.
- Use equivalent styling system tokens if visual results are materially the same.

---

## 30) Instructions for the Rebuilding AI

1. Read this full spec first.
2. Implement auth/role checks at both page and API layers.
3. Implement the API contract exactly (dates, errors, params, response shape).
4. Implement the DB query path:
   - scoped SCM rows + open PR set + roster + sync run + commit daily aggregate.
5. Reproduce all calculations in `scmDashboard.ts` behaviorally.
6. Build the page layout and components in the same section order.
7. Implement client state/fetch lifecycle exactly (including abort and dim-on-refresh).
8. Implement all empty/error/loading variants.
9. Implement responsive grids and sticky toolbar behavior.
10. Implement tests for route, formulas, filters, scope, and edge conditions.
11. If anything is marked `UNKNOWN`, choose minimal behavior and document that assumption in code comments/tests.

Do not invent additional product behavior beyond this contract.

---

## 31) Final Reconstruction Checklist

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

## 32) Known Unknowns / Explicit Uncertainties

- `UNKNOWN`: exact UI from runtime browser (pixel-perfect) beyond class-derived layout.
- `UNKNOWN`: any external analytics/instrumentation around this page (none observed in inspected files).
- `INFERRED`: browser locale effects on date rendering where `toLocaleDateString(undefined, ...)` is used.
- `ASSUMED`: no hidden server middleware beyond visible auth/proxy files affects this endpoint.

