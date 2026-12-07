# `/performance/events` Reverse-Engineering Reconstruction Specification

Document status: **Source-of-truth reconstruction spec**
Route under analysis: **`/performance/events`**
Evidence basis: repository source code, tests, schema, configuration
Confidence model:
- **CONFIRMED**: directly evidenced in code/tests.
- **INFERRED**: very likely from surrounding implementation.
- **ASSUMED**: reasonable expectation with no direct evidence.
- **UNKNOWN**: cannot be confirmed.

---

## 1. Mission

This document allows another AI to rebuild `/performance/events` — a per-person GitHub activity analytics page — with behaviorally equivalent functionality.

---

## 2. Dependency Graph

```text
/performance/events
├── page.tsx (server) → EventsView (client, 582 lines)
│   └── GET /api/performance/events → cached build
│       ├── scmActivity (Prisma, non-commit rows)
│       ├── loadCommitAggregates (raw SQL, commit counts)
│       ├── squadRosterMember (Prisma, roster)
│       ├── scmSyncRun (last sync)
│       ├── scmRowCap.ts (applyRowCap, SCM_ROW_CAP=12000)
│       ├── scmScope.ts (scmScopeFor, authorInScope — §2.4 visibility)
│       ├── events.ts (buildEventsSummary, buildUserDetail — pure logic)
│       └── cache.ts (cached — L1 memory + L2 Redis)
│
Shared infrastructure:
├── auth.ts, nav.ts (canViewEngineeringSections)
├── actor.ts (loadActorContext)
├── visibility.ts (resolveVisibleIds)
├── roster.ts (loadRosterContext)
├── config.ts (PerfConfig)
├── dateRange.ts (parseYmdRange)
├── dates.ts (defaultStartDate, localDateStr)
├── proxy.ts (session middleware)
└── (authenticated)/layout.tsx (shell)
```

---

## 3. Page Overview

### Route
`/performance/events`

### Purpose
Per-person GitHub activity analytics: MRs created, MRs approved (reviewed), commits (pushes), code churn (LoC added/removed/updated), comments, and repository spread. Supports date-range filtering, column sorting, and a per-person drill-down modal showing individual MR details with timing stats.

### Primary Users
- Roles: `admin`, `manager`, `supervisor` (**CONFIRMED**, `canViewEngineeringSections`).
- Requires `access_performance` permission.
- Data scoped by actor's visibility (§2.4).

### Entry Points
- Direct URL: `/performance/events`.
- Nav sidebar: "Events" under Engineering group with hint "GitHub activity per person".
- Cross-page links: person detail page links to `/performance/people/{userId}` from modal.

---

## 4. Server Page

**File:** `src/app/(authenticated)/performance/events/page.tsx`

```text
export const dynamic = "force-dynamic";
```

1. `getCurrentUser()` → null returns null.
2. `canViewEngineeringSections(user.role)` → false calls `notFound()`.
3. Computes default start date from newest `scmActivity.occurredAt` via semester logic.
4. Renders `<EventsView defaultStartDate={start} />`.

---

## 5. API Specification

### Endpoint: `GET /api/performance/events`

**File:** `src/app/api/performance/events/route.ts`
**`maxDuration = 120`**

### Authentication/Authorization
- Requires authenticated session + `access_performance` + `canViewEngineeringSections` → 403.

### Request Parameters
| Param | Required | Default | Description |
|-------|----------|---------|-------------|
| `start_date` | Yes | — | YYYY-MM-DD |
| `end_date` | No | today | YYYY-MM-DD, must be ≥ start |
| `login` | No | — | GitHub login for drill-down detail |
| `refresh` | No | — | `"true"` bypasses cache |

### Caching Strategy
- Key: `performance:scm_events:{scopeKey}:{startDate}:{endDate}`
- **`login` is deliberately excluded** from the cache key — switching between people within the same window is a cache hit. The drill-down is computed post-cache from the cached dataset.
- TTL: `cfg.cacheMinutesTeam` (default 15).

### Build Logic (on cache miss)

5 parallel queries:
1. **Non-commit SCM activity** (`kind != "commit"`): Prisma `findMany`, ordered `occurredAt desc`, limited to `SCM_ROW_CAP + 1` (12001).
2. **Squad roster members**: all, with id/name/division/githubLogin.
3. **Commit aggregates**: raw SQL grouping commits by `(login, repositoryId)` → count + lastAt.
4. **Last successful sync**: `scmSyncRun` with `status: "success"`, newest `finishedAt`.
5. **Latest activity timestamp**: `scmActivity.aggregate _max occurredAt`.

Post-query processing:
1. **Row cap**: `applyRowCap` trims to 12000, reports truncation metadata.
2. **Scope filtering**: `scmScopeFor` translates Jira visibility IDs → GitHub logins. `authorInScope` filters activity rows and commit aggregates. Unmapped authors hidden from scoped actors.
3. **Summary build**: `buildEventsSummary` aggregates per-person metrics.
4. **Serialization**: Dates → ISO strings for Redis compatibility.

Post-cache (on every request):
1. Rehydrate Dates from strings.
2. If `login` param set and in scope: `buildUserDetail` for drill-down.
3. If `login` out of scope: detail = null (no enumeration leak).

### Response Shape
```json
{
  "success": true,
  "period": { "start_date": "...", "end_date": "..." },
  "sync": { "at": "ISO8601 | null" },
  "summary": [
    {
      "login": "alice",
      "name": "Alice",
      "userId": 1,
      "division": "Backend",
      "mapped": true,
      "mrCreated": 5,
      "mrApproved": 3,
      "totalRepos": 2,
      "totalPushes": 42,
      "totalEvents": 55,
      "locAdded": 1200,
      "locRemoved": 800,
      "locUpdated": 700,
      "comments": 8
    }
  ],
  "detail": {
    "login": "alice",
    "timing": {
      "first_mr_created": "2026-07-01",
      "last_commit_date": "2026-08-15",
      "last_mr_close": "2026-08-14",
      "avg_age_days": 2.3
    },
    "mrs": [
      {
        "id": "#42",
        "number": 42,
        "title": "Fix checkout",
        "url": "https://...",
        "repo": "org/repo",
        "state": "merged",
        "reviewed": true,
        "locAdded": 100,
        "locRemoved": 50,
        "locUpdated": 50,
        "createdDate": "2026-08-10",
        "closeDate": "2026-08-12",
        "ageDays": 2
      }
    ]
  },
  "meta": { "empty_reason": "no_activity | no_sync | null", "unmapped_count": 2 },
  "truncation": { "truncated": false, "cap": 12000, "oldest_retained": null },
  "refreshed": false,
  "cache": { "store": "redis", "version": 1 }
}
```

### Error Responses
- `403`: Forbidden (auth/permission/role).
- `422`: Invalid date range.
- `500`: "Failed to load events data. Please try again."

---

## 6. Event Data Model

An "event" on this page is **not a domain entity** — it is a derived aggregation of `ScmActivity` rows. There is no `Event` table or lifecycle.

### Source: `scm_activities` table
| Column | Type | Notes |
|--------|------|-------|
| `id` | int PK | |
| `provider` | string | "github" |
| `repository_id` | int FK → scm_repositories | nullable |
| `external_id` | string | nullable, unique with provider+kind |
| `kind` | string | `pr`, `mr`, `commit`, `issue`, `comment` |
| `state` | string | nullable (e.g., "merged", "closed") |
| `title` | string | nullable |
| `url` | string | nullable |
| `author_email` | string | nullable |
| `author_name` | string | nullable |
| `author_handle` | string | GitHub login, nullable |
| `occurred_at` | datetime | indexed |
| `metadata` | string | JSON blob |

### PR Metadata Fields (parsed from `metadata` JSON)
- `created_at`: ISO string — PR creation date.
- `merged_at`: ISO string — PR merge date.
- `first_review_at`: ISO string — when first review was submitted.
- `additions`: number — lines added.
- `deletions`: number — lines deleted.
- `reviewers`: string[] — GitHub logins of reviewers.
- `number`: number — PR number.

---

## 7. Business Logic — Calculations

### 7.1 MR Created
Count of PR/MR activity rows where `created_at` (from metadata) falls within [start, end]. PRs merged in-window but created earlier contribute to total events and repos but NOT to MR Created or LoC counts.

### 7.2 MR Approved
Count of the person's own PRs that have a valid `first_review_at` in metadata. This means "the PR received at least one review", not that the person approved others' PRs.

### 7.3 Total Pushes
Sum of commit counts from SQL aggregates (commits per login per repo). Commits are never loaded as individual rows — only aggregated in SQL.

### 7.4 Total Events
Sum of all: non-commit activity rows (PRs, issues, comments) + commit counts.

### 7.5 LoC Calculations
Per PR (from metadata):
- **LoC Added** = `additions`
- **LoC Removed** = `deletions`
- **LoC Updated** = `min(additions, deletions)` — lines rewritten.

Only counted for MRs whose `created_at` is in range (same gate as MR Created).

### 7.6 Total Repos
Count of distinct repository IDs (or fullNames as fallback) across all activity types including commits.

### 7.7 Comments
Count of activity rows where `kind === "comment"`.

### 7.8 Summary Sorting
Default: `totalEvents` descending, then `name` ascending (alphabetical tiebreak).

### 7.9 MR Detail — Age Calculation
`ageDays = max(0, round(((merged_at ?? endDate) - created_at) / 86400000))`. Uses end date as fallback when not merged.

### 7.10 Average MR Age
Over merged MRs only (those with `closeDate`). `round(mean(ages) * 10) / 10`.

### 7.11 Detail Timing Aggregates
- `first_mr_created`: earliest `createdDate` among MRs.
- `last_commit_date`: latest `lastAt` from commit aggregates.
- `last_mr_close`: latest `closeDate` among MRs.

### 7.12 Roster Mapping
Authors with a roster match get real name + division. Unmapped authors appear as `@login` with `mapped: false`.

---

## 8. SCM Scope / Visibility (§2.4)

**File:** `src/lib/performance/scmScope.ts`

Translates Jira-user-id visibility scope to GitHub-login scope:
1. `scmScopeFor`: maps `visibleIds` → roster member IDs → GitHub logins.
2. `authorInScope`: checks if an author's handle is in the login set.
3. Fail-closed: unmapped authors (no roster row) are hidden from scoped actors.
4. Unrestricted actors (`visibleIds === null`) see all.

---

## 9. Row Cap / Truncation

**File:** `src/lib/performance/scmRowCap.ts`

- `SCM_ROW_CAP = 12000`.
- Fetches `cap + 1` rows to detect truncation.
- Rows ordered `occurredAt desc` — cap drops oldest rows.
- Truncation metadata reported to client: `{ truncated, cap, oldest_retained }`.
- Client shows amber warning when truncated.

---

## 10. Client Component: `EventsView`

**File:** `src/components/performance/EventsView.tsx` (582 lines)

### State
| State | Type | Initial | Purpose |
|-------|------|---------|---------|
| `start` | string | defaultStartDate | Applied start date |
| `end` | string | "" | Applied end date |
| `draftStart` | string | defaultStartDate | Draft start (uncommitted) |
| `draftEnd` | string | "" | Draft end (uncommitted) |
| `resp` | ApiResponse \| null | null | API response |
| `loading` | boolean | true | Fetch in progress |
| `error` | string \| null | null | Error message |
| `sort` | {col, dir} | {totalEvents, desc} | Sort state |
| `selected` | Person \| null | null | Row clicked for modal |
| `detail` | UserDetail \| null | null | Drill-down data |
| `detailLoading` | boolean | false | Detail fetch in progress |

### Filter Model
- Draft values bound to date inputs.
- Applied values drive the fetch.
- Presets immediately commit (set both draft and applied).
- "Apply" button commits draft → applied; disabled unless dirty.
- `filtersDirty = draftStart !== start || draftEnd !== end`.

### Data Fetching
- Summary fetch: `GET /api/performance/events?start_date=...&end_date=...` on `[start, end]` change.
- Detail fetch: `GET /api/performance/events?start_date=...&end_date=...&login=...` on `selected` change.
- Both use `AbortController` for cancellation.
- AbortError is silently ignored.

### UI Sections (top to bottom)

#### 10.1 Header Card
- Label: "GitHub activity"
- Title: "Events"
- Description text.
- Date pill showing period.
- Sync date display.
- Refresh button.

#### 10.2 Filters Card
- Start date input, End date input.
- Quick range presets: Semester / Month / 30 days / 2 weeks / 7 days (pill buttons).
- Active preset highlighted (indigo).
- Apply button.
- Unmapped author notice (when `unmapped_count > 0`).

#### 10.3 Error State
Red text in white card.

#### 10.4 Truncation Warning
Amber bordered card with `role="status"`. Shows cap count and oldest retained date.

#### 10.5 Empty State
Centered text card. Messages:
- `no_sync`: "No GitHub sync yet — connect GitHub and run a sync from Settings."
- `no_activity`: "No GitHub activity in this period. Try widening the date range."
- Fallback: "No data for this period."

#### 10.6 Summary Table
- Header: "People" with contributor count.
- Columns: User, MR Created, MR Approved, Total Repo, Total Pushes, Total Events, LoC Removed, LoC Added, LoC Updated, Comment.
- All columns sortable (click header toggles asc/desc; numeric default desc, name default asc).
- Sort indicators: ▲/▼ for active, ↕ for inactive.
- Row click opens detail modal.
- Row hover: indigo tint.
- LoC Removed: rose-600 text. LoC Added: emerald-700 text. Total Events: bold.
- Number formatting: `toLocaleString()`.
- Footer note explaining MR Approved, Total Pushes, LoC Updated definitions.
- Loading: `opacity-50` on tbody.

#### 10.7 Detail Modal (`DetailModal` sub-component)
- Overlay: `bg-slate-900/40`, click-outside to close, Escape to close.
- Header: Person name + "full profile →" link (if `userId` set, links to `/performance/people/{userId}`). Login, division, unmapped notice.
- Close button with `aria-label="Close"`.
- Stats chips grid (`grid-cols-3 sm:grid-cols-5`): MR Created, MR Approved, Total Repo, Total Pushes, Total Events, LoC Added, LoC Removed, LoC Updated, Comments, Avg MR age.
- Timing row: First MR created, Last commit, Last MR close.
- MR table:
  - Columns: Id, Title, Repo, State, Reviewed (✓/—), Added, Removed, Updated, Created, Closed, Age (d).
  - Scrollable: `max-h-[50vh]`.
  - Sticky header.
  - Title links to PR URL.
  - LoC colors same as summary.
- Loading: "Loading…" centered.
- Empty: "No merge requests created in this period."

---

## 11. Date and Time Logic

- App timezone: `APP_TIMEZONE` env (default `Asia/Jakarta`).
- Default start: semester start, anchored to newest `scmActivity.occurredAt`.
- API `end_date` defaults to today (`parseYmdRange({ endDefaultsToToday: true })`).
- Date range for queries: `start = new Date(\`${startDate}T00:00:00.000Z\`)`, `end = new Date(\`${endDate}T23:59:59.999Z\`)`.
- Preset logic (client-side): same as workload page (semester = server default, month = 1st of current month, 30/14/7 days back from client today via UTC).
- MR Created gating uses `inRange(created_at, start, end)` — both bounds inclusive.

---

## 12. State Management

All local React state. No URL sync for filters (unlike workload page). No Zustand/Redux/Context.

---

## 13. Loading / Empty / Error States

### Loading
- Initial: `loading=true`, table tbody gets `opacity-50`.
- No skeleton/spinner; table remains with previous data or empty.

### Empty
- `no_sync`: sync prompt.
- `no_activity`: widen range prompt.
- Default fallback message.

### Error
- API failure: red error text in card.
- Network error: "Network error. Please try again."
- AbortError silently ignored.

---

## 14. Permissions and Security

### Frontend
- Server page: `canViewEngineeringSections` role gate.
- No frontend permission-based column hiding.

### Backend
- `getCurrentUser` + `hasPermission(user, "access_performance")` + `canViewEngineeringSections`.
- Visibility scope via `scmScopeFor`/`authorInScope`.
- Out-of-scope `login` param returns `detail: null` (no enumeration).

---

## 15. Responsive Behavior

- Container: `max-w-[1280px] mx-auto px-4 py-4`.
- Filter grid: `sm:grid-cols-2 lg:grid-cols-4`.
- Tables: `overflow-x-auto`, `whitespace-nowrap`.
- Modal: `w-full max-w-5xl`, MR table `max-h-[50vh]` with scroll.
- Stats chips: `grid-cols-3 sm:grid-cols-5`.

---

## 16. Accessibility

**Implemented:**
- Truncation warning: `role="status"`.
- Close button: `aria-label="Close"`.
- Sort buttons: keyboard focusable, focus-visible ring.
- Semantic tables with `<thead>/<tbody>`.

**NOT IMPLEMENTED:**
- No ARIA sort attributes.
- No `role="dialog"` or `aria-modal` on detail modal.
- No skip navigation.
- No live region for loading state.

---

## 17. Performance Characteristics

- One summary fetch per applied date range.
- Detail fetch per row click (separate request with `login` param, but hits same cache).
- Commit aggregation done in SQL (never pulls commit rows to Node).
- Non-commit rows capped at 12000.
- Cache shared across login switches within same window.
- No pagination (all people rendered).
- No virtualization.

---

## 18. URL and Navigation

- No URL query parameter sync for date filters (unlike workload page).
- No deep linking to specific date ranges.
- Browser refresh resets to default semester range.
- Modal state not persisted in URL.
- Person link in modal navigates to `/performance/people/{userId}`.

---

## 19. Internationalization

- No i18n framework.
- All strings hard-coded English.
- Numbers formatted with `toLocaleString()` (browser locale).

---

## 20. Configuration and Settings

| Setting | Default | Effect |
|---------|---------|--------|
| `performance.cache_minutes_team` | 15 | Cache TTL for events build |
| `performance.full_access_pool` | "squad" | Visibility default |
| `APP_TIMEZONE` | "Asia/Jakarta" | Server date calculations |

---

## 21. Repository Structure

```text
src/
├── app/(authenticated)/performance/events/page.tsx
├── app/api/performance/events/
│   ├── route.ts
│   └── route.test.ts
├── components/performance/EventsView.tsx
├── lib/performance/
│   ├── events.ts
│   ├── events.test.ts
│   ├── scmScope.ts
│   ├── scmScope.test.ts
│   ├── scmRowCap.ts
│   ├── actor.ts
│   ├── cache.ts
│   ├── dateRange.ts
│   └── dates.ts
```

---

## 22. Tests

### Existing Tests (CONFIRMED)

1. **`src/app/api/performance/events/route.test.ts`** (157 lines):
   - 403 for unauthenticated, non-leadership.
   - 422 for invalid dates.
   - Unrestricted actor sees all logins.
   - Scoped actor sees only in-scope people.
   - Empty scope → empty summary.
   - Detail respects scope (out-of-scope login → null).

2. **`src/lib/performance/events.test.ts`** (116 lines):
   - MR Created counting (in-range only).
   - LoC math (additions, deletions, updated = min).
   - MR Approved (reviewed PRs).
   - Push/commit rollup.
   - Repo unioning.
   - Comment counting.
   - Roster name mapping.
   - Per-MR detail ordering.
   - Age calculation.
   - Timing summaries.

3. **`src/lib/performance/scmScope.test.ts`** (92 lines):
   - Login normalization.
   - Unrestricted passthrough.
   - Visible-id filtering.
   - Case insensitivity.
   - Null-login members.
   - Empty scope.
   - authorInScope behavior.

### Test Gaps
- No tests for `EventsView` component.
- No tests for row cap behavior in route context.
- No tests for preset/filter interactions.

---

## 23. User Interaction Flows

### Flow A: Initial Page Load
1. Navigate to `/performance/events`.
2. Server auth + role check.
3. Default start computed from newest SCM activity.
4. `EventsView` mounts, fetches summary data.
5. Loading state (table opacity).
6. Data returns, table renders sorted by total events desc.

### Flow B: Change Date Range
1. User changes draft date inputs.
2. Apply button becomes active.
3. User clicks Apply.
4. Applied values update, fetch fires.
5. Table updates.

### Flow C: Quick Preset
1. User clicks preset button.
2. Both draft and applied values set immediately.
3. Fetch fires.

### Flow D: Row Drill-Down
1. User clicks table row.
2. Modal opens with summary stats from the already-loaded person data.
3. Separate API call with `login` param fires.
4. Detail loading state in modal.
5. MR table renders.

### Flow E: Refresh
1. User clicks Refresh button.
2. Fetch fires (no cache bypass by default — `refresh` param not sent from summary fetch).
3. Data reloads.

---

## 24. Evidence Matrix

| Behavior | Evidence | Source | Confidence |
|----------|----------|--------|------------|
| MR Created = in-range created_at only | Source + test | `events.ts:188-191`, `events.test.ts` | CONFIRMED |
| LoC Updated = min(add, del) | Source + test | `events.ts:196`, `events.test.ts` | CONFIRMED |
| MR Approved = own PRs with review | Source + test | `events.ts:197`, `events.test.ts` | CONFIRMED |
| Login excluded from cache key | Source + comment | `route.ts:67-71` | CONFIRMED |
| Scope hides unmapped authors | Source + test | `scmScope.ts:13`, `route.test.ts` | CONFIRMED |
| Row cap = 12000 | Source | `scmRowCap.ts:14` | CONFIRMED |
| Commits aggregated in SQL | Source | `route.ts:26-45` | CONFIRMED |
| No URL sync for filters | Source | `EventsView.tsx` (no router.replace) | CONFIRMED |
| Detail modal no aria-modal | Source | `EventsView.tsx:462-464` | CONFIRMED |

---

## 25. Known Unknowns

- GitHub sync internals (write path) not investigated — only the read path documented.
- Exact PR metadata population relies on sync implementation.
- `scmSyncRun.summary` field contents not documented.
- Whether `loadCommitAggregates` respects visibility scope before caching: **CONFIRMED** — scope filtering happens post-query on cached data.

---

## 26. Implementation Contract

### MUST
- Preserve the per-person GitHub activity aggregation logic exactly.
- Preserve MR Created gating on `created_at` in range.
- Preserve MR Approved = own PRs with `first_review_at`.
- Preserve LoC Updated = `min(additions, deletions)`.
- Preserve commit aggregation in SQL (never load commit rows to Node).
- Preserve cache key excluding `login` (drill-down is post-cache).
- Preserve §2.4 visibility scope via SCM scope translation.
- Preserve row cap (12000) with truncation reporting.
- Preserve empty_reason logic (`no_sync`, `no_activity`).
- Preserve drill-down detail with timing aggregates.

### SHOULD
- Preserve summary table column order and sort behavior.
- Preserve modal layout and stats chips.
- Preserve date filter draft/applied model.
- Preserve preset buttons with active highlighting.

### MAY
- Internal code organization may differ.
- Equivalent styling acceptable if visual parity maintained.
- Cache key format may change if behavior preserved.

---

## 27. Instructions for the Rebuilding AI

1. Read this entire specification.
2. Implement auth/permission/visibility gates.
3. Implement the SQL commit aggregation and non-commit activity fetch.
4. Implement `scmScopeFor` and `authorInScope` scope translation.
5. Implement `applyRowCap` with truncation metadata.
6. Implement `buildEventsSummary` with exact MR Created/Approved/LoC rules.
7. Implement `buildUserDetail` with timing aggregates and MR age calculation.
8. Implement the caching layer with login excluded from key.
9. Implement the `EventsView` UI with all sections.
10. Implement the detail modal with stats chips and MR table.
11. Add tests covering the existing test matrix plus gaps.
12. Validate against the MUST contract.

---

## 28. Final Reconstruction Checklist

- [ ] Route implemented
- [ ] Authentication implemented
- [ ] Authorization + visibility scope implemented
- [ ] Dependency graph documented
- [ ] Event data model documented
- [ ] UI structure implemented
- [ ] Summary table with sorting implemented
- [ ] Detail modal with drill-down implemented
- [ ] API integration implemented
- [ ] SQL commit aggregation implemented
- [ ] Row cap + truncation implemented
- [ ] SCM scope filtering implemented
- [ ] Business calculations implemented (all 12 rules)
- [ ] Date/time logic implemented
- [ ] Filters + presets implemented
- [ ] State management implemented
- [ ] Loading states implemented
- [ ] Empty states implemented
- [ ] Error states implemented
- [ ] Responsive behavior implemented
- [ ] Accessibility implemented
- [ ] Cache strategy implemented (login excluded from key)
- [ ] Tests implemented
- [ ] Edge cases covered
