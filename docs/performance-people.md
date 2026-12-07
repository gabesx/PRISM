# `/performance/people` Reverse-Engineering Reconstruction Specification

Document status: **Source-of-truth reconstruction spec**
Route under analysis: **`/performance/people`** (directory list) and **`/performance/people/[id]`** (person detail)
Evidence basis: repository source code, tests, schema, configuration
Confidence model:
- **CONFIRMED**: directly evidenced in code/tests.
- **INFERRED**: very likely from surrounding implementation but not explicitly documented.
- **ASSUMED**: reasonable expectation with no direct evidence.
- **UNKNOWN**: cannot be confirmed from current code.

---

## 1. Mission

This document allows another AI to rebuild the complete `/performance/people` feature — both the people directory page and the per-person detail page — with behaviorally equivalent functionality, requiring no access to the original source.

---

## 2. Investigation Scope — Dependency Graph

```text
/performance/people
├── page.tsx (server) → PeopleTable (client)
│   └── GET /api/performance/people → loadActorContext → visibility scope
│
/performance/people/[id]
├── page.tsx (server) → PersonPerformanceView (client, 1311 lines)
│   ├── GET /api/performance/people/{id} → buildPersonPage (BFF, cached)
│   │   ├── loadIssues → issues.ts (NormIssue, effectiveSP, classifyStatus)
│   │   ├── buildUserDetail → userDetail.ts (DetailIssue, status classification)
│   │   ├── resolveChangelogDurations → jira.ts (changelog walk, rework/reopened)
│   │   ├── buildScmPersonTrends → scmPersonTrends.ts (GitHub bucketed metrics)
│   │   ├── buildJiraPersonThroughput → jiraPersonTrends.ts (Jira bucketed metrics)
│   │   ├── loadScmDashboard → scmDashboardQuery.ts (tasks_done, review_load, stale_prs)
│   │   ├── qualityItems → team.ts (bug/defect attribution)
│   │   ├── githubDaily → raw SQL scm_activities
│   │   ├── confluenceDaily → Confluence REST API
│   │   └── cycleTime, stuckWip, countRework → personPage.ts (inline)
│   ├── GET /api/performance/reported-detail → drill-down modal data
│   ├── PersonActivityHeatmap (365 lines)
│   ├── ReportedDetailModal (225 lines)
│   ├── Sparkline (shared dashboard component)
│   └── personBugDefects.ts (AC split, service/parent grouping)
│
Shared infrastructure:
├── auth.ts (session, roles, permissions)
├── nav.ts (canViewEngineeringSections, navigation catalog)
├── actor.ts (loadActorContext — config + users + roster + visibility)
├── visibility.ts (resolveVisibleIds, isSelfJiraUser, repairStaleIdsScope)
├── roster.ts (loadRosterContext — division/tribe/squad/github mapping)
├── config.ts (PerfConfig — 50+ settings)
├── cache.ts (cached — L1 memory + L2 Redis)
├── dateRange.ts (parseYmdRange)
├── dates.ts (working days, expected points, semester defaults)
├── proxy.ts (session middleware)
└── (authenticated)/layout.tsx (shell layout + permission gate)
```

---

## 3. Page Overview — People Directory

### Route: `/performance/people`

### Purpose
Roster-only directory of Jira users visible to the actor. Shows name, role/division, level, tribe, squad, and GitHub login mapping status. Entry point for navigating to individual person profiles.

### Access
- **CONFIRMED**: requires authenticated session + `access_performance` permission + role in `canViewEngineeringSections` (`admin`, `manager`, `supervisor`).
- Unauthenticated → redirect to `/login` (proxy middleware).
- Missing permission → 403 shell in layout.
- Wrong role → `notFound()` (404).

### Server Page (`src/app/(authenticated)/performance/people/page.tsx`)
- `export const dynamic = "force-dynamic"`.
- Checks `getCurrentUser()` then `canViewEngineeringSections(user.role)`.
- Renders `<PeopleTable />` inside a simple header with title "People" and subtitle "The people assigned to you — role, tribe, and squad."

### Client Component: `PeopleTable` (`src/components/performance/PeopleTable.tsx`, 172 lines)

**State:**
- `people: Person[]` — fetched list.
- `search: string` — text filter.
- `unmappedOnly: boolean` — toggle for GitHub-unmapped people.
- `loading: boolean`, `error: string | null`.

**Data fetch:** `GET /api/performance/people` on mount.

**Features:**
- Text search across name, role, tribe, squad, GitHub login (case-insensitive).
- "Show unmapped only" toggle filters to people where `github_login` is null.
- Table columns: Avatar (initials), Name (link), Role, Level, Tribe, Squad, GitHub.
- Each row links to `/performance/people/{user_id}`.
- Avatar: first two letters of name, random-seeded background color from `name.charCodeAt(0) % 5`.
- Loading state: centered spinner.
- Error state: red text message.
- Empty state: "No people match your search." or "No people found."

### API: `GET /api/performance/people` (`src/app/api/performance/people/route.ts`)

**Auth:** `getCurrentUser` + `hasPermission(user, "access_performance")` → 403.

**Response (success):**
```json
{
  "success": true,
  "count": 40,
  "unmapped": 5,
  "people": [
    {
      "user_id": 1,
      "name": "Alice",
      "role": "Backend",
      "level": "Senior",
      "tribe": "Commerce",
      "squad": "Checkout",
      "github_login": "alice"
    }
  ]
}
```

**Business rules:**
- `role` field: roster `divisionOf` if mapped, else raw Jira `role`.
- `github_login`: roster `githubLoginOf` if mapped, else null.
- People sorted alphabetically by name.
- `unmapped` count: people where `github_login` is null.

---

## 4. Page Overview — Person Detail

### Route: `/performance/people/[id]`

### Purpose
Complete individual performance profile for one Jira user: rhythm metrics, quality accountability, bug/defect analysis, work activity heatmap, and tabbed task lists.

### Server Page (`src/app/(authenticated)/performance/people/[id]/page.tsx`)

**Access control (multi-layer):**
1. Session check → null user returns null.
2. Parse numeric `id` param → invalid → `notFound()`.
3. Look up Jira user by id (must exist and not be deleted) → `notFound()`.
4. Self-view check: if the actor's own Jira user(s) match this id, allow even without engineering-section role. **CONFIRMED** via `isSelfJiraUser`.
5. Otherwise: require `canViewEngineeringSections(user.role)` → `notFound()`.
6. Visibility scope: if `visibleIds` is not null, the target must be in scope (or self) → `notFound()`.

**Server-side data resolution:**
- Compute semester-based default start date from latest `JiraTableHistory` / `JiraIssue` created dates.
- End date defaults to today in app timezone.
- Query params `start_date` / `end_date` override defaults if valid.
- Resolve roster member for target (GitHub/SCM bridging).
- Build visible-people list for the in-header person switcher.
- Pass all resolved props to `PersonPerformanceView`.

**Props passed to client:**
```typescript
type Props = {
  jiraUserId: number;
  name: string;
  people: { id: number; name: string }[];
  githubLogin: string | null;
  email: string | null;
  division: string | null;
  tribe: string | null;
  squad: string | null;
  rosterMemberId: number | null;
  jiraBrowseBase: string | null;
  defaultStart: string;
  defaultEnd: string;
};
```

---

## 5. BFF API: `GET /api/performance/people/[id]`

**File:** `src/app/api/performance/people/[id]/route.ts`
**`maxDuration = 300`** (changelog walk can be slow).

### Auth/Access
- Same as directory: `access_performance` + user existence.
- Target must exist in `jiraUsers` AND be in visibility scope (or self) → 404.
- Missing/out-of-scope and non-existent IDs both return 404 (no enumeration).

### Request
- `start_date` (required YYYY-MM-DD)
- `end_date` (required, defaults to today via `parseYmdRange({ endDefaultsToToday: true })`)
- `refresh=true` (optional cache bypass)

### Caching
- Key: `performance:person_page:{actor.id}:{target.id}:{startDate}:{endDate}`
- TTL: `cfg.cacheMinutesUserDetail` (default 15).
- Uses `cached()` (L1 memory + L2 Redis).

### Build: `buildPersonPage()` (`src/lib/performance/personPage.ts`, 546 lines)

Single-pass build that replaced 7 separate fetches. Key operations:

1. **Issue load:** `loadIssues(cfg, prev.start, endDate)` — spans both current AND prior window for cycle time comparison. Issues are narrowed with `inDateScope` for the current window.

2. **User detail:** `buildUserDetail` — classifies issues, computes effective SP, workflow status, creates `DetailIssue[]`.

3. **Changelog walk** (conditional on `cfg.useJiraChangelogInProgress`): resolves in-progress durations and status logs via Jira REST API. Applies to first `CHANGELOG_ISSUE_CAP` issues. Derives `days_in_status` for stuck WIP and `rework`/`reopened` counts.

4. **Stuck WIP:** in-progress issues sitting ≥ threshold days (from `performance.digest.project.stale_in_progress_days` setting, default 5).

5. **Cycle time:** Median days (created → resolved/merged) across both Jira closed tasks and GitHub merged PRs. Computed for current window and prior equally-sized window. Change percentage calculated.

6. **Rework/Reopened:** From changelog status logs. Rework = any backward status transition (higher stage → lower). Reopened = specifically from done (stage 3) back to active/backlog (stage ≤ 1).

   Stage rank heuristic:
   - 0: backlog/open/reopened (to do)
   - 1: in progress/doing/develop
   - 2: review/qa/test/verify/uat/staging
   - 3: done/closed/resolved/complete/shipped/merged/released

7. **Bug/Defect reported items:** Attribution is role-based:
   - QA/TE: `qa_union` (reporter OR owner OR assignee)
   - Engineers: `eng_union` (assignee OR owner)
   
   Items tagged with `kind: "defect" | "bug"` and sorted by date descending.

8. **Activity heatmap data:** Per-day event counts from:
   - GitHub: SQL aggregation on `scm_activities` by `author_handle`.
   - Jira: in-memory scan of matched issues (created + resolved dates).
   - Confluence: REST API fetch of pages created/updated by account ID.

9. **Trend rows:**
   - GitHub: `buildScmPersonTrends` (prs_merged, commits, tasks_closed, reviews, comments) bucketed by week, with prior-period comparison.
   - Jira: `buildJiraPersonThroughput` (completed points, tasks) bucketed by week.
   - Both are filtered to this person only (not whole team).
   - Engineering sections omitted for non-leadership roles (`canViewEngineeringSections`).

10. **Dashboard slices:** `loadScmDashboard` filtered to this person's roster member ID. Returns `tasks_done`, `review_load`, `stale_prs`.

### Response Shape
```json
{
  "success": true,
  "period": { "start_date": "...", "end_date": "..." },
  "issues": [{ "issue_key":"", "summary":"", "status":"", "workflow":"done|in_progress|backlog", "days_in_status": null }],
  "stuck_wip": { "threshold_days": 5, "items": [...], "unknown_age": 0 },
  "cycle_time": { "value_days": 3.9, "previous_days": 5.2, "change_pct": -25, "count": 12 },
  "rework": { "reopened": 0, "rework": 2 },
  "reported": {
    "items": [{ "key":"", "summary":"", "kind":"bug|defect", "status":"", "priority":"", "severity":"", "date":"", "service":"", "parentKey":"", "parentSummary":"", "labels":[] }],
    "ac_labels": ["ac-related"],
    "non_ac_labels": ["non-ac-related"],
    "attribution": "eng_union"
  },
  "activity": {
    "series": { "github": {"2026-08-01": 5}, "jira": {}, "confluence": {} },
    "confluence_warning": null
  },
  "trends": {
    "github": { "key":"alice", "name":"Alice", "metrics": { "prs_merged":{...}, "commits":{...}, ... } },
    "jira": { "key":"1", "name":"Alice", "metrics": { "points":{...}, "tasks":{...} } }
  },
  "dashboard": { "tasks_done":[], "review_load":[], "stale_prs":[], "stale_pr_threshold_days":3 },
  "refreshed": false,
  "cache": { "store": "redis", "version": 1 }
}
```

---

## 6. Drill-Down API: `GET /api/performance/reported-detail`

**File:** `src/app/api/performance/reported-detail/route.ts`
**`maxDuration = 120`**

Called lazily when user clicks a Bug & Defects breakdown cell in the detail page. Returns the full `DetailIssue` shape (with status logs from changelog walk) for the person's reported/attributed bugs and defects.

**Parameters:** `user_id`, `start_date`, `end_date`, `attribution=auto`, `refresh=true`.

**Response:** `{ success, user, period, items: DetailIssue[], jira_base_url, attribution, refreshed, cache }`.

---

## 7. Drill-Down API: `GET /api/performance/quality-items`

**File:** `src/app/api/performance/quality-items/route.ts`

Returns lighter-weight quality items (no changelog walk). Used by team dashboard drill-down. Also accessible from people pages. Supports `kind=bug|defect|all` and `attribution=auto|reporter`.

---

## 8. Client Component: `PersonPerformanceView` (1311 lines)

**File:** `src/components/performance/PersonPerformanceView.tsx`

### State Management
All local React state:
- `start`, `end` — date range (initialized from server props).
- `switcherOpen`, `switchQuery` — person switcher dropdown.
- `data: Payload | null` — fetched BFF response.
- `tab` — active tasks tab: `assigned | pr_authored | reported | reviewed`.
- `detail`, `detailLoading`, `detailModal` — drill-down modal state.

### URL Synchronization
- Uses `window.history.replaceState` (not `router.replace`) to sync `start_date`/`end_date` into URL.
- Reason: page is `force-dynamic`, so a navigation would re-run the server component unnecessarily.

### Data Fetching
- Single fetch to `/api/performance/people/{id}?start_date=...&end_date=...` on mount and when `jiraUserId`, `start`, or `end` changes.
- Uses `AbortController` for cancellation on superseding requests.
- On non-success or error: sets `data` to null.

### UI Sections (top to bottom)

#### 8.1 Back Link
"← Back to People" linking to `/performance/people`.

#### 8.2 Identity Header
- Person name as dropdown trigger for person switcher.
- Switcher: searchable dropdown, max 200 results, Escape to close, click-outside to close.
- Division badge pill.
- Identity line: GitHub login, email, tribe · squad.
- Date range picker: two `<input type="date">` fields.

#### 8.3 Roster Warning
Amber banner when `rosterMemberId == null`: "No GitHub/roster mapping for this person..."

#### 8.4 Highlights Section (conditional on `rosterMemberId != null`)
3-column grid:
- Merged PRs (top 5 by recency)
- Closed tasks (top 5)
- Reviews (top 5)
Each item links externally. Shows "None in range." when empty.

#### 8.5 Currently Slowing Them Down
Two sub-sections:
- **Sitting in progress:** Issues where `days_in_status >= threshold`. Shows up to 8, with "+N more". Days ≥ 2× threshold shown in red. Unknown-age count noted.
- **PRs in review:** Stale PRs from dashboard data. Shows age in days and reviewed/unreviewed status.

#### 8.6 Rhythm Section
5 cards in `sm:grid-cols-2 lg:grid-cols-5` grid:
1. **Events** — combined GitHub activity (prs_merged + commits + tasks_closed + reviews + comments). Has sparkline and delta.
2. **In progress** — point-in-time count of `workflow === "in_progress"` issues. No sparkline.
3. **Closed** — combined Jira tasks + GitHub tasks_closed. Has sparkline and delta.
4. **Merged PRs** — GitHub `prs_merged` metric. Has sparkline and delta.
5. **Reviews** — GitHub `reviews` metric. Has sparkline and delta.

Each card (`RhythmCardView`): label, value (number or text), sparkline (top-right), sub-caption, delta text ("▲ +X% vs prior" or "→ no change").

#### 8.7 Quality & Accountability Section
3 cards:
1. **Median cycle time** — `value_days` formatted as "Xd", count of closed items.
2. **Reopened** — tasks moved back from done after closing.
3. **Rework** — total backward status transitions.

#### 8.8 Bug & Defects Section
Visible only when there are reported items. Contains:

1. **Summary table:** Person name, Bugs count, Defects count, Bug ratio (bugs÷defects, "∞" if defects=0), Bug slip (bugs÷total %).
   - Bug/defect counts are clickable to open drill-down modal.

2. **By severity:** `HeatTable` with canonical order: Critical, Major, Moderate, Minor, Low, Unspecified.
   - Red heat cells: darker = more relative to max in row.
   - Cells clickable → drill-down modal filtered by severity.

3. **By priority:** Same `HeatTable`, order: Highest, High, Medium, Low, Lowest, Unspecified.

4. **AC-related vs non-AC:** Table with rows: AC-related, Non-AC, Unlabelled.
   - Classification by Jira labels. AC labels win when both match.
   - Totals clickable → drill-down modal.

5. **By service/feature:** Table grouped by `service` field. Null → "Unassigned" (sorted last).

6. **By epic/parent:** Horizontal bar chart grouped by `parentKey`. Label = `parentSummary (parentKey)`. No parent → "No epic" (sorted last). Each bar clickable → drill-down.

7. Attribution note: "reported, owned, or assigned to" (QA) vs "assigned to or owned by" (engineer).

#### 8.9 Work Activity Heatmap
`PersonActivityHeatmap` component (365 lines):
- Source filter: all / github / jira / confluence.
- Granularity: Day / Week / Month.
- Day view: GitHub-style 7-row calendar grid with month labels.
- Week/Month view: single-row tile layout.
- Color levels: 5 levels (slate-100 → emerald-500) based on relative value.
- Hover tooltip: date label + total events + per-source breakdown.
- Total events count shown. Peak unit count shown.
- Confluence warning displayed if present.

#### 8.10 Tasks Section
Tabbed interface:
- **Assigned** (Jira issues) — with status filter + pagination (`useStatusPaging`).
- **PR authored** (merged PRs from dashboard).
- **Reported** (bugs/defects) — with status filter + pagination.
- **Reviewed** (reviews from dashboard).

Each tab shows a table with Title, Source, Status columns. Status uses `StatusBadge` (color-coded by workflow). Links to Jira (if `jiraBrowseBase` set) or GitHub URLs.

**Pagination:** `useStatusPaging` hook provides status filter dropdown, page size selector (10/20/100/All), previous/next buttons, range display.

#### 8.11 Drill-Down Modal
`ReportedDetailModal` (225 lines):
- Triggered by clicking counts in Bug & Defects section.
- Lazy-loads from `/api/performance/reported-detail`.
- Full-screen overlay with scrollable table.
- Columns: Key (Jira link), Summary, Created, Updated, Actual start, Actual end, In Progress duration, Status log (per-status time totals), Type badge, Status, Sprint, Story pt, Est. pt, Work duration, Assignee, Reporter.
- Escape to close, click backdrop to close.
- `role="dialog" aria-modal="true"` on overlay.

---

## 9. Business Logic — Calculations

### 9.1 Effective Story Points
`effectiveSP = max(storyPoint ?? 0, estimatedStoryPoint ?? 0)`

### 9.2 Cycle Time (Median)
- Pool: Jira done tasks (created → resolved) + GitHub merged PRs (created → merged).
- Median of days for current window and prior equally-sized window.
- `change_pct = round(((current - previous) / previous) * 1000) / 10` when previous > 0, else null.
- Rounded to 1 decimal place.

### 9.3 Previous Window
`prevWindow(start, end)`: start = `new Date(startMs - dayMs - spanMs)`, end = `new Date(startMs - dayMs)`.

### 9.4 Bug Ratio / Bug Slip
- Bug ratio: `(bugs / defects).toFixed(2)`, "∞" if defects=0 and bugs>0, "0.00" if both 0.
- Bug slip: `Math.round((bugs / (bugs + defects)) * 100)%`, "0%" if both 0.

### 9.5 Rework Detection (Stage Rank)
Keyword-based heuristic on status name:
- Stage 3: accept, closed, done, resolved, complete, shipped, merged, released
- Stage 2: review, qa, test, verif, uat, staging
- Stage 1: progress, doing, develop, in dev
- Stage 0: everything else
- Rework: any transition where `to_stage < from_stage`.
- Reopened: transition from stage 3 to stage ≤ 1.

### 9.6 Days in Current Status
From last changelog entry's `at` timestamp: `(now - at) / 86400000`, rounded to 1 decimal.

### 9.7 Stuck WIP
Issues where `workflow === "in_progress"` AND `days_in_status >= threshold`. Sorted by days descending. Threshold from setting `performance.digest.project.stale_in_progress_days` (default 5).

### 9.8 Sparkline Combination
`combineMetrics`: element-wise sum of sparkline arrays, sum values/previous, recompute change_pct.

### 9.9 AC Classification
`classifyAc(labels, acLabels, nonAcLabels)`: AC labels win when both match. Neither → "unlabelled". Case-insensitive.

### 9.10 QA User Detection
`isQaUser(division, fallbackRole, cfg)`: checks against `cfg.qaDivisionNames` and `cfg.testEngineerRoles`. Division preferred over fallback role unless blank/Other.

### 9.11 Issue-to-User Matching
`issueMatchesUser(issue, userId, isQa)`: assignee match always. QA users also match on tester.

### 9.12 Bug/Defect Attribution
- `reporter`: reporter name match only.
- `qa_union`: reporter OR owner OR assignee.
- `eng_union`: assignee OR owner.

---

## 10. Database Entities

Same entities as documented in `performance-workload.md` plus:

- **`scm_activities`**: used for GitHub daily counts (raw SQL), merged PRs, review extraction from metadata.
- **`squad_roster_members`**: bridges Jira user to GitHub login, used for SCM dashboard queries.
- **`jira_users`**: core person dimension. `appUserId` and `email` used for self-view detection.
- Soft-delete pattern (`deletedAt: null`) on Jira users and issues.

---

## 11. Date and Time Logic

- App timezone: `APP_TIMEZONE` env (default `Asia/Jakarta`).
- Server dates use `localDateStr` (timezone-aware).
- Default range: current semester start → today. Falls back to previous semester if latest issue predates current semester.
- API `end_date` defaults to today (`parseYmdRange({ endDefaultsToToday: true })`).
- Client URL sync uses `window.history.replaceState`.
- Client date inputs use browser locale for display; YYYY-MM-DD for API.

---

## 12. Filters and Controls

### Directory Page
- Text search: filters across name/role/tribe/squad/github (client-side).
- Unmapped toggle: `github_login === null`.

### Detail Page
- Date range: two date inputs, changes trigger re-fetch.
- Person switcher: dropdown with search, navigates via `router.push`.
- Tasks tab: assigned/pr_authored/reported/reviewed.
- Status filter per tab (assigned, reported).
- Page size: 10/20/100/All.
- No URL persistence for tab/status/pagination.

---

## 13. State Management

All local React state. No Zustand/Redux/Context/TanStack Query.
- URL sync for date range only (replaceState).
- No browser storage.
- Server-side caching via `cached()`.

---

## 14. Loading / Empty / Error States

### Loading
- Directory: centered spinner SVG.
- Detail: `data === null` renders sparse page (no skeleton); activity section shows "Loading…".
- Drill-down modal: "Loading…" text centered.

### Empty States
- Directory: "No people found." or "No people match your search."
- Detail — no roster mapping: amber warning banner.
- Highlights: "None in range." per column.
- Stuck WIP: "Nothing has been sitting in the same status that long."
- Bug & Defects: "No bugs or defects [attributed phrase] this person in this range."
- Tasks tabs: per-tab empty messages ("No assigned Jira tasks in this range.", etc.).
- Activity: "Loading…" when data not yet available (no explicit empty state after load).

### Error States
- Directory API failure: red error text.
- Detail API failure: `data` stays null (no explicit error banner; page shows loading-like state).
- Drill-down modal: empty items array on failure.

---

## 15. Permissions and Security

### Frontend
- Directory page: `canViewEngineeringSections` role gate.
- Detail page: self-view bypass + role gate + visibility scope.

### Backend
- Both API routes: `hasPermission(user, "access_performance")`.
- Detail BFF: visibility scope check + self-view fallback.
- Missing/out-of-scope users return 404 (no enumeration leak).
- Non-engineering actors see no SCM trends/dashboard sections (null in payload).
- Admin-only data already stripped server-side in `buildUserDetail` (not relevant here — this is person-level, not team-level).

---

## 16. Responsive Behavior

- Container: `max-w-6xl mx-auto px-4 py-6 sm:px-6`.
- Highlights grid: `sm:grid-cols-3`.
- Rhythm cards: `sm:grid-cols-2 lg:grid-cols-5`.
- Quality cards: `sm:grid-cols-3`.
- Tables: `overflow-x-auto`.
- Activity heatmap day grid: `min-w-[760px]` with horizontal scroll.
- Person switcher: fixed-width 272px dropdown.
- Drill-down modal: `w-[min(1400px,96vw)]`, `max-h-[75vh]` scroll.

---

## 17. Accessibility

**Implemented:**
- Drill-down modal: `role="dialog"`, `aria-modal="true"`, `aria-label`, Escape key close, click-outside close.
- Close button: `aria-label="Close"`, focus ring.
- Semantic tables with `<thead>`/`<tbody>`.
- Interactive elements use `<button>` with `type="button"`.
- Person switcher: `autoFocus` on search input.
- Focus visible rings on interactive controls.
- Icons use `aria-hidden` where decorative.

**NOT IMPLEMENTED:**
- No ARIA sort states on tables.
- No skip navigation.
- No live region announcements for data loading.
- Color conveys status (workflow badges) with limited non-color redundancy.

---

## 18. Performance Characteristics

- One primary API request per page view (BFF pattern).
- BFF does single `loadIssues` spanning current + prior window.
- SCM work runs in parallel with issue loading.
- Changelog walk is bounded by `CHANGELOG_ISSUE_CAP`.
- `maxDuration = 300` for BFF, `maxDuration = 120` for drill-down.
- Response cached per actor+target+range.
- Drill-down modal fetches lazily (only on click), cached client-side by range string.
- No pagination on API (all issues returned); client paginates.
- No virtualization.

---

## 19. URL and Navigation

- `/performance/people` — no query parameters.
- `/performance/people/[id]?start_date=...&end_date=...` — date range persisted via replaceState.
- Person switcher navigates via `router.push` (adds history entry).
- Back link is a regular `<Link>` to `/performance/people`.
- Browser refresh restores date range from URL.
- Tasks tab/status/pagination not persisted in URL.

---

## 20. Internationalization

- No i18n framework.
- All strings hard-coded English.
- Dates formatted as YYYY-MM-DD for API; `en-US` locale for modal date display (`toLocaleDateString`, `toLocaleTimeString`).
- Numbers use default JS formatting.

---

## 21. Configuration and Settings

Key settings affecting this feature (from `PerfConfig`):

| Setting | Default | Effect |
|---------|---------|--------|
| `performance.cache_minutes_user_detail` | 15 | BFF cache TTL |
| `performance.cache_minutes_team` | 15 | Shared issue cache TTL |
| `performance.use_jira_changelog_in_progress` | false | Enables changelog walk for rework/stuck WIP |
| `performance.digest.project.stale_in_progress_days` | 5 | Stuck WIP threshold |
| `performance.qa_division_names` | ["QA","TE"] | QA role detection |
| `performance.test_engineer_roles` | ["TEST_ENGINEER",...] | QA fallback detection |
| `performance.defect_issue_type_names` | ["Defect",...] | Defect type matching |
| `performance.bug_issue_type_names` | ["Bug"] | Bug type matching |
| `performance.ac_related_labels` | ["ac-related"] | AC classification |
| `performance.non_ac_related_labels` | ["non-ac-related"] | Non-AC classification |
| `performance.expected_sp_per_week` | 50 | Expected SP calculation |
| `performance.use_indonesian_holidays` | false | Working day calculation |
| `jira.url` | "" | Jira browse base URL |
| `performance.full_access_pool` | "squad" | Visibility scope default |

---

## 22. Dependencies

- Framework: Next.js App Router.
- UI: React, Tailwind CSS.
- Icons: `lucide-react` (X icon in modal).
- Charts: Custom inline SVG (heatmap, sparklines).
- ORM: Prisma + raw SQL.
- Cache: `@upstash/redis` (optional).
- Auth: `jose` (JWT), `bcryptjs`.
- No external chart library.

---

## 23. Repository Structure

```text
src/
├── app/(authenticated)/performance/people/
│   ├── page.tsx                    (directory list page)
│   └── [id]/page.tsx               (person detail page)
├── app/api/performance/
│   ├── people/route.ts             (directory API)
│   ├── people/[id]/route.ts        (BFF API)
│   ├── people/[id]/route.test.ts   (BFF tests)
│   ├── quality-items/route.ts      (quality drill-down)
│   └── reported-detail/route.ts    (reported detail drill-down)
├── components/performance/
│   ├── PeopleTable.tsx             (directory client component)
│   ├── PersonPerformanceView.tsx   (detail client component, 1311 lines)
│   ├── PersonActivityHeatmap.tsx   (activity heatmap, 365 lines)
│   ├── PersonTrendTable.tsx        (trend table, used elsewhere)
│   └── ReportedDetailModal.tsx     (drill-down modal, 225 lines)
├── lib/performance/
│   ├── personPage.ts              (BFF build logic, 546 lines)
│   ├── personBugDefects.ts        (AC/service/parent grouping)
│   ├── personBugDefects.test.ts   (grouping tests)
│   ├── scmPersonTrends.ts         (GitHub trend metrics)
│   ├── scmPersonTrends.test.ts    (bucket/enumerate tests)
│   ├── jiraPersonTrends.ts        (Jira throughput metrics)
│   ├── userDetail.ts              (issue detail builder)
│   ├── team.ts                    (quality items, attribution)
│   ├── visibility.ts              (scope, self-view)
│   ├── roster.ts                  (roster context)
│   ├── actor.ts                   (actor context)
│   ├── config.ts                  (PerfConfig)
│   ├── issues.ts                  (issue loading/classification)
│   ├── dates.ts                   (date utilities)
│   ├── dateRange.ts               (query param parsing)
│   └── cache.ts                   (L1/L2 cache)
```

---

## 24. Tests and Verification

### Existing Tests (CONFIRMED)

1. **`src/app/api/performance/people/[id]/route.test.ts`** (185 lines):
   - 403 unauthenticated.
   - 403 missing `access_performance`.
   - 404 out-of-scope person.
   - 404 unknown user.
   - 422 invalid/inverted date range.
   - Full payload sections present.
   - Single `loadIssues` call (regression against N+1).
   - Only target person's trend row returned.
   - Non-leadership role omits engineering sections.

2. **`src/lib/performance/personBugDefects.test.ts`** (59 lines):
   - `classifyAc`: AC wins ties, case-insensitive, unlabelled fallback.
   - `splitByAc`: correct bug/defect/total per bucket.
   - `groupByService`: null → Unassigned sorted last.
   - `groupByParent`: summary+key label, No epic sorted last.

3. **`src/lib/performance/scmPersonTrends.test.ts`** (28 lines):
   - `bucketStart`: week snaps to Monday, month to 1st.
   - `enumerateBuckets`: correct key enumeration.

### Test Gaps (must implement)
- No tests for `PersonPerformanceView` component.
- No tests for `PeopleTable` component.
- No tests for `personPage.ts` business logic (cycle time, rework, stuck WIP).
- No tests for `reported-detail` API route.
- No tests for `quality-items` API route.

---

## 25. User Interaction Flows

### Flow A: Browse People Directory
1. Navigate to `/performance/people`.
2. Auth/role checks pass.
3. `PeopleTable` mounts, fetches `/api/performance/people`.
4. Loading spinner shown.
5. Data returns, table renders.
6. User types in search → client filters.
7. User toggles "unmapped only" → client filters.
8. User clicks person row → navigates to `/performance/people/{id}`.

### Flow B: View Person Detail
1. Navigate to `/performance/people/[id]`.
2. Server resolves auth, visibility, dates, roster member.
3. `PersonPerformanceView` renders with resolved props.
4. Client fetches BFF endpoint.
5. Sections render progressively as data arrives.
6. User changes date range → URL updates, re-fetch fires.

### Flow C: Person Switcher
1. User clicks person name in header.
2. Dropdown opens with search.
3. User types to filter.
4. User clicks a different person.
5. `router.push` navigates to new person page.
6. New data fetched.

### Flow D: Bug & Defects Drill-Down
1. User clicks a count in severity/priority/AC/service/epic table.
2. Modal opens.
3. If not already cached, fetches `/api/performance/reported-detail`.
4. Modal shows full issue detail table filtered by clicked predicate.
5. User presses Escape or clicks backdrop to close.

### Flow E: Tasks Tab Navigation
1. User clicks tab (Assigned/PR authored/Reported/Reviewed).
2. Tab state updates, table content switches.
3. Assigned/Reported tabs have status filter + pagination.
4. User changes status filter → resets to page 1.
5. User changes page size → resets to page 1.

---

## 26. Evidence Matrix

| Behavior | Evidence | Source | Confidence |
|----------|----------|--------|------------|
| Self-view bypass | Source code | `[id]/page.tsx:41-48`, `visibility.ts:isSelfJiraUser` | CONFIRMED |
| BFF replaces 7 fetches | Source + test | `personPage.ts:36-50`, `route.test.ts:159` | CONFIRMED |
| Single loadIssues call | Test assertion | `route.test.ts:161` | CONFIRMED |
| Non-eng actor omits SCM | Test assertion | `route.test.ts:175-183` | CONFIRMED |
| Attribution is role-based | Source code | `personPage.ts:436` | CONFIRMED |
| Cycle time pools Jira+GitHub | Source code | `personPage.ts:207-274` | CONFIRMED |
| Rework uses stage-rank heuristic | Source code | `personPage.ts:178-201` | CONFIRMED |
| AC labels win ties | Test assertion | `personBugDefects.test.ts:24` | CONFIRMED |
| Stuck WIP threshold from setting | Source code | `personPage.ts:432` | CONFIRMED |
| URL sync via replaceState | Source code | `PersonPerformanceView.tsx:441-449` | CONFIRMED |
| Drill-down is lazy-loaded | Source code | `PersonPerformanceView.tsx:574-587` | CONFIRMED |
| No explicit error UI on detail | Source code | `PersonPerformanceView.tsx:460-466` | CONFIRMED |

---

## 27. Known Unknowns and Limitations

- `CHANGELOG_ISSUE_CAP` value: defined in `jira.ts`, not read during this investigation. **UNKNOWN** exact value.
- Confluence REST API specifics (`fetchConfluencePersonPageList`): not fully investigated. **INFERRED** it returns `{ created, updated, warning }`.
- `loadScmDashboard` internals when `personId` is set: **INFERRED** to filter SCM data to that person's roster member.
- Exact responsive breakpoints beyond Tailwind defaults: **ASSUMED** standard Tailwind (`sm: 640px`, `lg: 1024px`).
- Browser timezone interaction with date inputs: **INFERRED** uses browser locale default.

---

## 28. Implementation Contract

### MUST
- Preserve both routes (`/performance/people` and `/performance/people/[id]`).
- Preserve BFF pattern (single API call for detail page).
- Preserve self-view access bypass.
- Preserve role-based bug/defect attribution (QA vs engineer).
- Preserve cycle time calculation (median, Jira+GitHub pool, prior window comparison).
- Preserve rework/reopened stage-rank heuristic.
- Preserve stuck WIP detection with configurable threshold.
- Preserve AC classification (AC wins ties).
- Preserve visibility scope enforcement (backend, not just frontend).
- Preserve empty_reason / empty state behaviors.
- Preserve non-engineering actor restrictions on SCM sections.
- Preserve URL date persistence via replaceState.

### SHOULD
- Preserve component hierarchy and section ordering.
- Preserve heatmap visualization (day/week/month modes).
- Preserve drill-down modal lazy loading pattern.
- Preserve person switcher with search.
- Preserve pagination controls (status filter + page size + prev/next).

### MAY
- Internal helper organization may differ.
- Equivalent styling approach acceptable if visual parity maintained.
- Cache key structure may differ if TTL/invalidation behavior preserved.

---

## 29. Instructions for the Rebuilding AI

1. Read this entire specification.
2. Implement auth/permission/visibility gates first.
3. Implement the people directory (simpler, validates auth stack).
4. Implement the BFF `buildPersonPage` with all sub-computations.
5. Implement the `PersonPerformanceView` UI section by section.
6. Implement the drill-down modal and its lazy-fetch pattern.
7. Implement the activity heatmap with all three granularities.
8. Implement tests covering the existing test matrix plus gaps.
9. Validate against the MUST contract.

For any `UNKNOWN` item: choose the smallest conservative implementation and document the assumption.

---

## 30. Final Reconstruction Checklist

- [ ] `/performance/people` route implemented
- [ ] `/performance/people/[id]` route implemented
- [ ] Authentication implemented
- [ ] Authorization + visibility scope implemented
- [ ] Self-view bypass implemented
- [ ] People directory UI implemented
- [ ] Person detail UI implemented (all sections)
- [ ] BFF API implemented
- [ ] Quality-items API implemented
- [ ] Reported-detail API implemented
- [ ] Business calculations implemented (cycle time, rework, stuck WIP, attribution, AC split)
- [ ] Activity heatmap implemented
- [ ] Drill-down modal implemented
- [ ] Person switcher implemented
- [ ] Tasks tabs with pagination implemented
- [ ] Date range URL sync implemented
- [ ] Loading states implemented
- [ ] Empty states implemented
- [ ] Error states implemented
- [ ] Responsive behavior implemented
- [ ] Accessibility implemented
- [ ] Configuration/settings documented
- [ ] Tests implemented
- [ ] Edge cases covered
