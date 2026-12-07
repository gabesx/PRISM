# PRD — Performance Module

**Purpose:** Portable, implementation-agnostic specification of the Performance dashboard. Everything needed to rebuild this feature in any stack (Go, Node/JS, etc.) without behavior drift: API contracts, data model, business formulas, authorization rules, and configuration. Framework-specific notes appear only in Appendix A.

**Conventions:** dates are `YYYY-MM-DD` strings; timestamps are ISO-8601; money-like numbers are decimals; "SP" = story points. Pseudocode uses `//` comments.

---

## 1. Overview

The Performance module reports engineering throughput per person, sourced from Jira. It has two pages backed by three read APIs and one admin action:

| Surface | Path | Purpose |
|---|---|---|
| Page A | `GET /performance` | Team dashboard: one row per Jira user with aggregate metrics |
| Page B | `GET /users/{jiraUserId}/performance?start_date=...` | Drill-down: one person's metrics + issue list |
| API 1 | `GET /api/performance` | Data for Page A |
| API 2 | `GET /api/users/{jiraUserId}/performance` | Data for Page B |
| API 3 | `GET /api/users/{jiraUserId}/performance/status-log` | Per-issue time-in-status detail for Page B |
| API 4 | `POST /api/performance/backfill` | Admin: rebuild reporting tables from raw sync data |

`{jiraUserId}` is the internal ID of a **Jira user record** (reporting dimension), *not* an application user ID.

### Data flow

```
Jira Cloud ──sync──▶ raw_history (jira_table_history: 1 row per issue per sync)
                        │  backfill (latest snapshot per issue_key)
                        ▼
              star schema: issues + dimensions (users, projects, statuses, ...)
                        │  read path (3 modes, precedence below)
                        ▼
                 Performance APIs ──▶ dashboard pages
```

Read-path mode precedence:
1. **live_jira** — if `use_jira_live_jql` = true and Jira credentials configured: query Jira directly via JQL.
2. **jira_table_history** — if `use_jira_table_history` = true (default): read latest snapshot per issue from raw history.
3. **database** — otherwise: read the backfilled star schema.

All three modes must produce rows that satisfy the same classification rules (§6). Issues from live/history modes carry a flag (`from_jira_live` / `from_jira_history`) that switches classification to name/category-based rules instead of dimension-ID-based rules.

---

## 2. Roles, Permissions, Authorization

### 2.1 Permission gate
Every endpoint (pages + APIs) requires the permission **`access_performance`**. Default grants: roles `admin`, `manager`, `supervisor`. Without it → HTTP 403.

### 2.2 Role resolution (returned in every API response as `role`)
```
if !user.hasPermission("access_performance"): abort 403
if user.hasAnyRole(["admin","supervisor"]): return upper(firstRoleName)  // "ADMIN" | "SUPERVISOR"
else: return "MANAGER"
```

### 2.3 Admin-only behavior
`isAdmin = user.hasRole("admin")`. Admins additionally get: quality columns (`defect_count`, `bug_count`), admin columns (`kpi_state`, `utilization_status`, `utilization_ratio`, `carry_over_rate`, `avg_sprint`, `velocity`, `estimation_classification`, `score`), summary fields `avg_score` + `avg_carry_over_rate`, the `health` filter + `health_counts`, sorting by `score|kpi_state|carry_over_rate|velocity`, the backfill action, and the **squad/tribe rollups view** (§3.2a). For non-admins these fields are **removed from the payload** (not nulled), the entire `rollups` block is omitted, and admin-only sort requests silently fall back to `sort=name asc`.

### 2.4 Visibility scope (row-level security)
Each application user has three nullable JSON-array scope attributes:

| Attribute | Contains |
|---|---|
| `performance_roles_scope` | squad division names (e.g. `["QA"]`) |
| `performance_tribes_scope` | tribe names |
| `performance_jira_user_ids_scope` | explicit Jira-user IDs |

Resolution algorithm → returns `visibleIds: int[] | null` (`null` = unrestricted):
```
repairStaleIdsScope(actor)             // re-canonicalize IDs after backfill re-created rows
if all three scopes are null:
    if full_access_pool == "all": return null            // every jira user
    else ("squad", default):      return squadRosterIds  // members configured in Settings → Squad
ids = union( idsForDivisions(roles_scope)
           , idsForTribes(tribes_scope)
           , explicit ids_scope )      // OR semantics across the three lists
return ids                             // may be [] → sees nobody
```
Semantics: `null` = no restriction; `[]` = zero visibility (team list is empty, detail is 404).

Enforcement points:
- Team list: candidate Jira users filtered to `visibleIds`.
- Issue queries: `assignee_id IN visibleIds OR tester_id IN visibleIds`.
- User detail: `assertVisible(actor, jiraUserId)` → **HTTP 404** (not 403 — prevents ID enumeration) when the target is outside scope.

### 2.5 Visibility settings admin UI
`GET|POST /settings/performance-visibility`, guarded by `manage_users` permission. Editable accounts = users with role admin/supervisor/manager plus anyone holding `access_performance`. Saving writes the three scope attributes and **must invalidate the entire performance cache** (§9) and emit an audit event.

---

## 3. API Contracts

### 3.0 Common
- Envelope on success: `success: true`, `role: "ADMIN"|"SUPERVISOR"|"MANAGER"`, `refreshed: bool`, `cache: {store: string, version: int}`, `timestamp: ISO-8601`.
- Envelope on error: `{"success": false, "message": string}` with appropriate HTTP status. Never leak internal exception details in production (generic message: `"Failed to load performance data. Please try again."`, HTTP 500).
- Shared date params: `start_date` **required**, format `Y-m-d`; `end_date` optional, `Y-m-d`, must be ≥ `start_date`. `end_date=null` means "through today" for metrics (and open-ended in live-JQL mode).
- `refresh=true` bypasses cache and rebuilds.

### 3.1 `GET /api/performance` (team list)

**Query params**

| Param | Rule | Default |
|---|---|---|
| `start_date` | required, Y-m-d | — |
| `end_date` | optional, Y-m-d, ≥ start_date | null (today) |
| `page` | int ≥ 1 | 1 |
| `per_page` | int, 1–50 (clamped) | `list_per_page` (20) |
| `search` | string ≤255; matched case-insensitive substring against user name, role, tribe, squad | null |
| `tribe` | string ≤255, exact match | null |
| `squad` | string ≤255, exact match | null |
| `sort` | one of `name, score, kpi_state, carry_over_rate, avg_sprint, velocity, completion_rate` | `name` |
| `sort_dir` | `asc` \| `desc` | `asc` |
| `health` | `all, attention, red, yellow, green` (admin only; `all`→no filter; `attention`→red∪yellow) | null |
| `refresh` | boolean | false |

**Response 200**
```jsonc
{
  "success": true,
  "role": "ADMIN",
  "show_admin_columns": true,
  "refreshed": false,
  "period": {
    "start_date": "2026-07-01",
    "end_date": "2026-07-06",          // resolved (today if omitted)
    "working_days": 4,                  // §7
    "expected_points": 20.0,            // §7
    "data_coverage": {                  // §3.5
      "mode": "jira_table_history",     // "live_jira" | "database" | "jira_table_history"
      "latest_created_date": "2026-07-05",
      "suggested_start_date": "2026-07-01",
      "suggested_end_date": "2026-07-05",
      "period_has_local_data": true
    }
  },
  "summary": {                          // over ALL filtered rows (pre-pagination, pre-health-filter)
    "member_count": 12,
    "total_completed_point": 143.5,     // round 2
    "total_assigned_point": 201.0,      // round 2
    "total_expected_points": 240.0,     // round 2
    "team_completion_rate": 0.7139,     // completed/assigned, round 4, 0 if assigned=0
    "avg_score": 11.96,                 // admin only — stripped for non-admin
    "avg_carry_over_rate": 0.0812,      // admin only — stripped for non-admin
    "avg_completion_rate": 0.7011       // round 4
  },
  "data": [ /* team rows, §3.2 */ ],
  "rollups": { /* squad/tribe aggregates, §3.2a — ADMIN ONLY; whole block omitted for non-admin */ },
  "meta": {
    // empty-state block (§3.6); all-null when data is non-empty
    "empty_reason": null, "message": null,
    "jira_user_count": null, "visible_jira_user_count": null,
    "visibility_mode": null, "visibility_label": null, "issues_in_period": null,
    "pagination": {
      "current_page": 1, "per_page": 20, "total": 12,
      "last_page": 1, "from": 1, "to": 12      // from/to null when total=0
    },
    "filter_options": { "tribes": ["Commerce"], "squads": ["Checkout"] },  // distinct non-empty values among visible users, sorted
    "summary_scope": "team",
    "health_filter": null,                       // echo of applied health filter (admin)
    "health_counts": {"red": 2, "yellow": 3, "green": 7}   // admin only, counted BEFORE health filter; null for non-admin
  },
  "cache": { "store": "redis", "version": 4 },
  "timestamp": "2026-07-06T10:00:00+07:00"
}
```

**Processing order (must be preserved):** build all filtered rows (cacheable) → compute `summary` + `health_counts` over all rows → apply `health` filter → sort → paginate. So pagination `total` reflects the health-filtered set, while `summary`/`health_counts` reflect the unfiltered set.

### 3.2 Team row object

A row exists only for Jira users with ≥ 1 attributed, non-excluded issue in the period (zero-activity users are omitted).

| Key | Type | Definition |
|---|---|---|
| `user_id` | int | Jira user internal ID |
| `display_id` | string\|null | Jira account ID |
| `name` | string | resolved display name |
| `role` | string\|null | squad division if mapped, else stored Jira role |
| `level` | string\|null | seniority level |
| `tribe` | string\|null | resolved from user's project context |
| `squad` | string\|null | idem |
| `primary_project_key` | string\|null | most frequent project among the user's issues |
| `expected_points` | float | §7 (same for all rows in a period) |
| `completion_rate` | float | `total_point>0 ? round(completed_point/total_point, 4) : 0.0` |
| `kpi_state` | string | `green|yellow|red`, §6.6 — admin only |
| `utilization_status` | string | `UNDER_UTILIZED|AS_EXPECTED|OVER_UTILIZED|UNKNOWN`, §6.7 — admin only |
| `utilization_ratio` | float\|null | `expected>0 ? round(total_point/expected, 4) : null` — admin only |
| `total_task` | int | count of attributed issues (§6.2, excluded statuses removed §6.4) |
| `total_point` | float | Σ effective SP (§6.1), round 2 |
| `in_progress_task` / `in_progress_point` | int / float | issues classified in-progress (§6.5), points round 2 |
| `completed_task` / `completed_point` | int / float | issues classified done (§6.5), points round 2 |
| `backlog_task` | int | `max(0, total − in_progress − completed)` |
| `backlog_point` | float | `round(max(0, total_point − in_progress_point − completed_point), 2)` |
| `defect_count` | int | issues of defect types **reported by** this user in period (§6.8) — admin only |
| `bug_count` | int | idem for bug types — admin only |
| `carry_over_rate` | float | `total>0 ? round(carryOverTask/total, 4) : 0.0`; carry-over = `sprint_count > 1` — admin only |
| `avg_sprint` | int | `carryOverTask>0 ? round(mean(sprint_count of carry-over issues)) : 0` — admin only |
| `velocity` | int | `completed_task>0 ? round(completed_point/completed_task) : 0` — admin only |
| `score` | float | §6.9, round 2 — admin only |
| `estimation_classification` | string | dominant classification §6.10 — admin only |

**Sorting rules:** `kpi_state` uses order `red=0 < yellow=1 < green=2`; `name` is case-insensitive string compare; `score, carry_over_rate, avg_sprint, velocity, completion_rate` are numeric; any other value falls back to name. `desc` negates the comparison.

### 3.2a Squad/tribe rollups (admin only)

**Admin-only feature.** Aggregate rows grouping the team into squads and tribes, for a top-down read of the same period. Computed over the **full filtered row set** (post visibility/search/tribe/squad filters, but pre-pagination and pre-`health` filter — the same basis as `summary`), so the rollup totals reconcile exactly with the team `summary`. The entire block is **omitted from the payload for non-admins** (not nulled) — no aggregate is exposed to non-admin roles.

Shape:
```jsonc
"rollups": {
  "squads": [ /* one RollupRow per squad, most-completed first */ ],
  "tribes": [ /* one RollupRow per tribe, most-completed first */ ]
}
```

Members with no squad/tribe are grouped under the literal key `"Unassigned"`. Each list is sorted by `completed_point` descending.

**RollupRow**

| Key | Type | Definition |
|---|---|---|
| `key` | string | squad or tribe name; unmapped members fall under `"Unassigned"` |
| `member_count` | int | rows in the group |
| `total_task` / `total_point` | int / float | Σ over members (points round 2) |
| `completed_task` / `completed_point` | int / float | Σ over members (points round 2) |
| `in_progress_task` / `in_progress_point` | int / float | Σ over members |
| `backlog_task` / `backlog_point` | int / float | Σ over members |
| `expected_points` | float | group capacity = Σ per-member expected (§7) |
| `completion_rate` | float | `Σcompleted_point / Σtotal_point`, round 4, 0 if 0 |
| `defect_count` / `bug_count` | int | Σ over members (§6.8) |
| `carry_over_rate` | float | task-weighted mean: `Σ(rate·total_task) / Σtotal_task`, round 4 |
| `utilization_ratio` | float\|null | `Σexpected>0 ? round(Σtotal_point/Σexpected, 4) : null` |
| `avg_score` | float | mean of member `score` (§6.9), round 2 |
| `health_counts` | `{red,yellow,green}` | member `kpi_state` (§6.6) tally |

Since the whole block is admin-only, no per-field stripping applies within a RollupRow. Drill-down (selecting a rollup row to filter the team list to that group) is a UI affordance and carries no additional contract.

### 3.3 `GET /api/users/{id}/performance` (user detail)

**Query params:** `start_date` (required), `end_date`, `page` (≥1, default 1), `per_page` ∈ {50, 100, 200, `"all"`} (default `user_issues_per_page`=100; `"all"` = single page), `search` (≤255; case-insensitive substring across `issue_key + summary + status + type`), `refresh`.

**Errors:** 404 if the Jira user doesn't exist, is outside the actor's visibility scope, **or has zero throughput issues in the period** (all three are indistinguishable by design). Message: `"No performance data found for this user."`

**Response 200** — envelope §3.0 plus:
```jsonc
"data": {
  "user": { "id": 331, "name": "Jane Doe" },
  "throughput_scope": {
    "squad_division": "QA",             // or "Other" when unmapped
    "is_qa": true,                      // §6.3
    "assignee_rule": "assignee_or_tester",   // "assignee" for non-QA
    "date_rule": "created in selected period (or updated/resolved when created_date is missing)"
    // live-JQL mode variants:
    //   end_date given:  "created in selected period (live Jira JQL)"
    //   end_date null:   "created >= start (live Jira JQL, no end date — matches Jira open range)"
  },
  "metrics": {
    "total_task": 42,
    "total_point": 96.5,                        // Σ effective SP over ALL issues (pre-search/pagination)
    "completed_point": 61.0,                    // Σ effective SP of done issues
    "working_days": 4,
    "expected_points": 20.0,
    "classification_breakdown": { "ON_TIME": 20, "OVER_ESTIMATE": 5, "UNKNOWN": 17 },
    "in_progress_duration_avg": "3.2h",         // formatted §8; null when no data
    "in_progress_duration_total": "1.6d",
    "in_progress_duration_issue_count": 12      // issues with a positive duration
  },
  "issues": [ /* §3.4, sorted by created_date desc (fallback updated_date desc) */ ],
  "pagination": {
    "current_page": 1,
    "per_page": 100,             // = total when mode "all"
    "per_page_mode": "100",      // "50"|"100"|"200"|"all"
    "total": 42, "last_page": 1, "from": 1, "to": 42   // from/to null when total=0
  }
}
```
Note: `metrics` are computed over the **full** issue set; `search` and pagination only affect the `issues` array. Cache stores the full build; search/pagination are applied post-cache.

### 3.4 Issue object (user detail)

| Key | Type | Definition |
|---|---|---|
| `id` | int\|null | internal issue ID (null in live mode) |
| `issue_key` | string | e.g. `AL-1234` |
| `summary` | string\|null | |
| `created_date` | date\|null | |
| `type` | string\|null | issue type name |
| `status` | string | status name; fallback: status-category name; final fallback literal `"Unknown Status"` (log a warning) |
| `story_point` | float\|null | delivered SP |
| `estimated_story_point` | float\|null | estimate SP |
| `effective_story_point` | float | `max(story_point ?? 0, estimated_story_point ?? 0)` |
| `sprint_count` | int | number of sprints the issue appeared in (0 default) |
| `sprint` | string\|null | current/last sprint name |
| `actual_start` / `actual_end` | datetime\|null | actual-date custom fields, falling back to history row values |
| `duration` / `duration_seconds` | string\|null / int\|null | `actual_end − actual_start`; null if either missing or negative; formatted per §8 |
| `in_progress_duration` / `in_progress_duration_seconds` | string\|null / int\|null | time in in-progress statuses (§6.11); falls back to stored `in_progress_duration_seconds` when resolver yields nothing; only positive values, else null |
| `status_log` | array | status transition entries when resolved via changelog (may be empty) |
| `classification` | string | §6.10 per issue |
| `assignee` / `engineer` / `tester` / `owner` | string\|null | resolved display names (account IDs must be translated to names; unresolvable → null) |
| `updated_date` | date\|null | |
| `resolved_at` | datetime\|null | when the issue reached a done status |
| `resolution_date` | date\|null | `resolved_at` truncated to date |

### 3.5 `GET /api/users/{id}/performance/status-log`

Params: `start_date` (required), `end_date`, `refresh`. Forces changelog-based resolution (most accurate, slower).

```jsonc
"data": { "issues": {
  "AL-1234": {
    "in_progress_duration_seconds": 11520,   // null unless > 0
    "in_progress_duration": "3.2h",          // §8
    "status_log": [ { /* from,to,at,seconds entries */ } ]
  }
} }
```

### 3.6 Empty-state meta (`meta` of API 1 when `data` is empty)

`empty_reason` ∈ and its trigger conditions, evaluated in order:

| Reason | Condition | UI message intent |
|---|---|---|
| `stale_local_data` | local mode, newest issue `created_date` < `start_date` | tell user their range starts after the newest synced task; suggest range from `data_coverage` |
| `schema_missing` | reporting tables absent/unqueryable | tell admin to run migrations + backfill |
| `no_jira_users` | zero Jira users in reporting tables | run backfill / sync |
| `scope_empty` | actor's resolved visibility = `[]` | ask admin to fix visibility settings |
| `scope_no_match` | scope non-null but matches 0 users | check squad/tribe mappings |
| `no_issues_in_period` | visible users exist, 0 issues in range | widen the range (message varies with data coverage) |
| `no_activity` | fallback | widen the range |

`data_coverage` (also inside `period`): `mode`; `latest_created_date` = max issue created date in local source; `suggested_start_date` = semester start containing that date (Jan 1 if month ≤ 6, else Jul 1); `suggested_end_date` = latest created date; `period_has_local_data` = `start_date ≤ latest_created_date`. In live mode: `{mode:"live_jira", others null, period_has_local_data:true}`.

Also returned when empty: `jira_user_count` (total), `visible_jira_user_count` (null if unrestricted), `visibility_mode`/`visibility_label` (human description of actor scope), `issues_in_period` (count).

### 3.7 `POST /api/performance/backfill`

Guards in order: permission gate → `admin` role (else 403 `"Admin access is required to run performance backfill."`) → web-maintenance flag `ALLOW_WEB_MIGRATE` (else 403). Runs the backfill job (§10) synchronously, records an audit log row, flushes the performance cache. Success: `{"success":true,"message":"Performance backfill completed (N issues).","performance_backfill":{...status}}`. Failure: 500 with message + status; log the error with user ID.

---

## 4. Page requirements (server-rendered shells)

Both pages render a shell + config object; data loads client-side from the APIs.

**Page A** (`/performance`) receives: `defaultStartDate` (§5), `defaultEndDate=null`, `showAdminColumns`, `showKpiStatus`, `showCompletionBadge`, `showAttentionSummary`, `cacheMinutes`, `perPage`, and backfill block `{url, enabled: isAdmin && webMigrateEnabled, historyAvailable, historyCount}`. Table colspan: admin → 22 (21 if KPI column hidden), non-admin → 12.

**Page B** (`/users/{id}/performance`) receives: `userId`, `defaultStartDate`, `jiraBrowseBase` (Jira base URL, trailing slash stripped — for `"{base}/browse/{issue_key}"` links), `issuesPerPage`, `issuesPerPageOptions=[50,100,200,"all"]`. Server must run the §2.4 visibility assert before rendering.

---

## 5. Default period ("semester") rule

```
now = today
semesterStart = (now.month <= 6) ? Jan 1 of now.year : Jul 1 of now.year
if mode == live_jira: return semesterStart
latest = max(created_date of non-deleted local issues)   // ignore errors → return semesterStart
if latest != null and latest < semesterStart:
    // fall back to PREVIOUS semester
    return (now.month <= 6) ? Jul 1 of (now.year - 1) : Jan 1 of now.year
return semesterStart
```
Default `end_date` is always null (= today).

---

## 6. Business rules (normative)

### 6.1 Effective story points
```
effectiveSP(issue) = max(story_point ?? 0, estimated_story_point ?? 0)
```
(SQL equivalent: `GREATEST(COALESCE(story_point,0), COALESCE(estimated_story_point,0))`.)

### 6.2 Throughput attribution — who owns an issue
```
issueMatchesUser(issue, userId, isQa):
    if issue.assignee_id == userId: true
    else if isQa and issue.tester_id == userId: true
    else: false
```
Engineers are credited by **assignee only**; QA members by **assignee OR tester**. When grouping team issues, one issue may appear under several users (assignee + tester); de-duplicate per user by `issue_key`.

### 6.3 QA membership
```
division = divisionByUserName[name] ?? divisionByAccountId[accountId] ?? "Other"
isQa(division, fallbackRole):
    if division equalsIgnoreCase any of qa_division_names (default ["QA"]): true
    else if division is "" or "Other":
        fallbackRole equalsIgnoreCase any of test_engineer_roles
        (default ["TEST_ENGINEER","Test Engineer","test engineer","test-engineer"])
    else: false
```
Division maps come from the Settings → Squad roster (name → division, accountId → division).

### 6.4 Excluded issues (dropped from ALL throughput math)
An issue is excluded when its status name case-insensitively **contains** any of: `cancel`, `reject`, `drop`, `declin`. (Config: `excluded_throughput_status_name_patterns`, `%` wildcards stripped, substring match.) Excluded issues never count toward totals, completion, carry-over, backlog, or the user-detail list.

### 6.5 Status classification (done / in-progress / backlog)

Pattern matching helper: strip `%` from pattern, lowercase both sides, `contains()`.

**DB mode** (issue has dimension `status_id`):
```
doneStatusIds = statuses whose jira_reference_id ∈ done_status_reference_ids   // default ['10049','10041','10231','10058']
                (fallback if none matched: statuses whose name LIKE any done_status_name_patterns, default ['%done%','%closed%'])
isDone       = status_id ∈ doneStatusIds
isInProgress = !isDone AND statusName matches in_progress_status_name_patterns  // default ['%progress%']
backlog      = everything else
```

**Live/history mode** (issue flagged `from_jira_live` / `from_jira_history`) — evaluate in order:
```
isDone:
  1. statusCategory.key  equalsIgnoreCase any done_status_category_keys   (default ['done'])
     or statusCategory.name equalsIgnoreCase any done_status_category_names (default ['Done','Complete'])
  2. else jira status reference id (string) ∈ done_status_reference_ids
  3. else statusName matches done_status_name_patterns
isInProgress (only if !isDone):
  1. statusCategory key/name matches in_progress_status_category_keys/names (default ['indeterminate'] / ['In Progress'])
  2. else statusName matches in_progress_status_name_patterns
```

### 6.6 KPI health (`kpi_state`)
```
if assignedTotalPoints <= 0: "red"
ratio = completedPoints / assignedTotalPoints
if ratio >= kpi_green_min_ratio  (0.9): "green"
if ratio >= kpi_yellow_min_ratio (0.7): "yellow"
else: "red"
```

### 6.7 Utilization
```
if expectedPoints <= 0: "UNKNOWN"
ratio = assignedTotalPoints / expectedPoints
if ratio < utilization_under_max_ratio (0.8): "UNDER_UTILIZED"
if ratio > utilization_over_min_ratio  (1.1): "OVER_UTILIZED"
else: "AS_EXPECTED"
```

### 6.8 Quality counts (`defect_count`, `bug_count`)
Count of **distinct issues reported by** the person (reporter field, matched by display name, case-insensitive fallback) within the period, where the issue type name equals (case-insensitive, exact) one of:
- defects: `defect_issue_type_names` default `["Defect","Defect Sub-task","Defect Task"]`
- bugs: `bug_issue_type_names` default `["Bug"]`

Date scope for quality: `created_date` in `[start, end]`; when `created_date` is null, fall back to `updated_date` in range. These counts intentionally match the Leaderboard/Bug-Budget reporter counts.

### 6.9 Score
```
score = isQa ? round(completedPoint + defectCount − 2*bugCount, 2)
             : round(completedPoint − defectCount − 2*bugCount, 2)
```
(QA is rewarded for finding defects; everyone is penalized double for bugs; non-QA is penalized for defects attributed to their work.)

### 6.10 Estimation classification (per issue + dominant per user)
```
classify(sp, est):
    if sp == null or est == null or est <= 0 or sp <= 0: "UNKNOWN"
    if sp > est: "UNDER_ESTIMATE"     // delivered more than estimated
    if sp < est: "OVER_ESTIMATE"      // delivered less than estimated
    else: "ON_TIME"
dominant(user) = the classification with the highest count among the user's issues,
                 ties broken by order estimation_dominance_order
                 (default ["ON_TIME","UNDER_ESTIMATE","OVER_ESTIMATE"]);
                 "UNKNOWN" when no issue classifies
```

### 6.11 In-progress duration (time-in-status)
Priority per issue:
1. Parsed `chart_time_in_status` payload from history (supports: array of `{status, seconds}` objects, status-keyed object, or Jira's encoded string `{statusId}_*:*_{count}_*:*_{millis}_*|*_...`). Sum durations for statuses classified in-progress; exclude done and excluded statuses and `exclude_time_in_status_reference_ids`.
2. Jira changelog walk (when `use_jira_changelog_in_progress_duration` = true, or always for the status-log endpoint): iterate status transitions, sum wall-clock time spent in in-progress statuses; also emit `status_log` entries.
3. Stored `in_progress_duration_seconds` on the issue row.
Only positive values are reported; otherwise null.

### 6.12 Date scoping of throughput issues
```
if created_date available:  created_date >= start AND (end == null OR created_date <= end)
else:                       updated_date BETWEEN [start, end ?? today]
                            OR resolution_date BETWEEN [start, end ?? today]
```
Live-JQL mode mirrors this on Jira's `created` field (open-ended when `end_date` null).

---

## 7. Working days & expected points

```
workingDays(start, end):
    if end < start: 0
    count days that are not Sat/Sun
    if use_indonesian_holidays (default true): also exclude Indonesian public holidays
```

Capacity is a **configurable weekly rate**, pro-rated by working days — not a
per-day constant. `performance.expected_sp_per_week` (Settings → Performance,
default **50**) is the capacity of one full five-day week:

```
expectedPoints(start, end=null→today):
    if end < start: 0.0
    round(expected_sp_per_week * workingDays(start,end) / 5, 2)
```

A full five-day week yields exactly the configured value; two weeks yield twice
it. At the default of 50/week this is 10 SP per working day.

`expected_points` is period capacity per person and is identical for every team
row. It feeds `utilization_status` / `utilization_ratio` (§6.7) and the Workload
capacity board only — `score`, `completion_rate` and `kpi_state` derive from
`total_point` and are independent of it.

> **Superseded (2026-08-17).** Earlier revisions specified a fixed regime with a
> hard cutoff at 2026-01-01 — 1 point per working day before, 5 after, with a
> split calculation for ranges straddling the boundary. The shipped
> implementation never had that cutoff, and the configurable weekly rate has
> been tuned in production, so the spec now follows the code. The straddle
> split and its §13.3 acceptance case no longer apply.

## 8. Duration formatting

```
format(seconds):
    null or <= 0     → null
    >= 86400         → round(seconds/86400, 1) + "d"    // "1.6d"
    < 3600           → round(seconds/60) + "m"          // "45m"
    otherwise        → round(seconds/3600, 1) + "h"     // "3.2h"
```

---

## 9. Caching (behavioral requirements)

- All expensive reads are cached with a **global version number**; effective key = `v{version}:{logical key}`. Invalidation = increment version (never enumerate keys).
- Logical keys must include every input that changes the result: actor's visibility scope hash, start/end dates, filters (search/tribe/squad) for team rows; actor + jiraUserId + dates for user detail; `:status_log` suffix for the log.
- Key families: `performance:team_filtered_rows_v2:*` (team list; Confluence-aware payload), `performance:team_filtered_rows:*` (export/leaderboard), `performance:filter_options:*`, `performance:user_detail:*` (+`:status_log`), `performance:issues_in_period_count:*`, `performance:jql_throughput:*`.
- TTLs (minutes, all configurable): team rows 15, user detail 15, filter options 60, list-meta counts 60, history/JQL fetches 15, division maps 60, Jira status lookup 1440. TTL ≤ 0 disables that cache.
- Store: configurable; prefer Redis when available, else default store.
- **Must flush** (version bump) on: backfill completion, visibility settings change, relevant data migrations.
- Every response reports `cache: {store, version}`; `refresh=true` bypasses read-through but still repopulates.
- Sorting, health filtering, and pagination happen **after** cache retrieval (only the unsorted filtered row set is cached). For user detail, the full unpaginated build is cached; search/pagination applied per request.

---

## 10. Data model

### 10.1 Entities (reporting star schema)

**jira_user** (person dimension)
```
id PK · app_user_id FK→app users, nullable · jira_account_id unique, nullable
name · email? · role? · level? · tribe? · squad? · is_active bool default true
timestamps · soft-delete
index (role, tribe, squad)
```

**jira_issue** (fact)
```
id PK · issue_key unique · summary? · created_date? (indexed)
project_id FK? · issue_type_id FK? · status_id FK? · priority_id FK? · severity_id FK? · service_id FK?
assignee_id FK?→jira_user · engineer_id FK?→jira_user · tester_id FK?→jira_user · owner_id FK?→jira_user
story_point decimal(10,2)? · estimated_story_point decimal(10,2)?
in_progress_duration_seconds bigint? · updated_date date? · resolution_date date?
sprint_count int default 0 · timestamps · soft-delete
indexes: (updated_date, resolution_date), (assignee_id, status_id), (engineer_id, tester_id, owner_id)
all FKs: on delete → set null
```

**Dimensions** — `jira_project` (jira_project_id unique?, project_key unique, name), `jira_issue_type` (name unique, jira_reference_id? indexed), `jira_status` (name unique, jira_reference_id? indexed), `jira_priority` / `jira_severity` / `jira_service` (name unique). All soft-deleted + timestamped.

**raw_history** (`jira_table_history`) — append-only sync log, 1 row per issue per sync. Performance reads the **latest row per issue_key**. Fields used: issuekey, summary, created/updated/resolved, issuetype, status, status_category, priority, project, story_points, story_point_estimate, assignee, engineer_assignee (JSON), tester_assignee, owner, reporter, sprint fields, chart_time_in_status (JSON/encoded), actual_start, actual_end, raw payload, synced_at.

**app user additions** — the three visibility-scope JSON arrays (§2.4).

### 10.2 Backfill (raw_history → star schema)
Triggered by CLI (`performance:backfill-from-jira-history [--reset]`), the settings page, or API 4.
```
optionally truncate star-schema tables (--reset)
for latest snapshot per issuekey:
    upsert dimensions by name (project, type, status, priority, service)
    upsert jira_user by account id / name (assignee, engineer, tester, owner)
    map person fields: parse accountId out of JSON blobs; resolve to jira_user ids
    sprint_count: count sprints in the raw sprint custom field; fallback 1 when a sprint name exists
    in_progress_duration_seconds: parse chart_time_in_status
    upsert jira_issue (500-row chunks)
flush performance cache; write audit row (who, when, row counts)
```
Companion jobs: `performance:sync-jira-statuses` (populate `jira_status.jira_reference_id` from Jira, optionally persisting per `jira_status_backfill_to_database`); `performance:audit-data-integrity` (report missing status_category / chart_time_in_status / unresolved person JSON).

---

## 11. Configuration reference

Every value below must be externally configurable. Names are the current env keys; a port should keep the semantics and defaults.

**Data source:** `PERFORMANCE_USE_JIRA_TABLE_HISTORY`=true · `PERFORMANCE_USE_JIRA_LIVE_JQL`=false · `PERFORMANCE_USE_JIRA_CHANGELOG_IN_PROGRESS`=false

**Jira connection:** `JIRA_URL` · `JIRA_USERNAME` · `JIRA_API_TOKEN` · `JIRA_ENABLED`

**Jira custom-field IDs:** story points `customfield_10029` · SP estimate `customfield_10016` · fallback estimate `timeoriginalestimate` · sprint `customfield_10020` · tester `customfield_10042` · owner `customfield_10048` · engineer `customfield_10265` · actual start `customfield_10008` · actual end `customfield_10009` · in-progress duration (none)

**Classification (defaults):** done reference IDs `['10049','10041','10231','10058']` · done name patterns `['%done%','%closed%']` · done category keys/names `['done']` / `['Done','Complete']` · in-progress patterns `['%progress%']` · in-progress category keys/names `['indeterminate']` / `['In Progress']` · excluded patterns `['%cancel%','%reject%','%drop%','%declin%']` · defect type names `['Defect','Defect Sub-task','Defect Task']` (ref IDs `['10232','10063','10038']`, patterns `['%defect%']`) · bug type names `['Bug']` (ref ID `['10022']`, pattern `['%bug%']`)

**People:** `qa_division_names=['QA']` · `test_engineer_roles=['TEST_ENGINEER','Test Engineer','test engineer','test-engineer']` · `PERFORMANCE_FULL_ACCESS_POOL=squad` (`squad|all`)

**Thresholds:** KPI green ≥ 0.9, yellow ≥ 0.7 · utilization under < 0.8, over > 1.1 · estimation dominance order `['ON_TIME','UNDER_ESTIMATE','OVER_ESTIMATE']` · `expected_sp_per_week` = 50 (§7) · `PERFORMANCE_USE_INDONESIAN_HOLIDAYS=true`

**Pagination:** team `PERFORMANCE_LIST_PER_PAGE=20` (hard cap 50) · user issues `PERFORMANCE_USER_ISSUES_PER_PAGE=100`, options `[50,100,200,'all']`

**Caching (minutes):** team 15 · user detail 15 · filter options 60 · list meta 60 · history 15 · JQL 15 · division map 60 · status lookup 1440 · store `PERFORMANCE_CACHE_STORE` (null → auto Redis)

**Live JQL tuning:** max results/assignee 5000 · assignees/query 15 · timeout 60s

**UI flags:** `PERFORMANCE_SHOW_KPI_STATUS`, `PERFORMANCE_SHOW_COMPLETION_BADGE`, `PERFORMANCE_SHOW_ATTENTION_SUMMARY` (all true)

**Ops:** `ALLOW_WEB_MIGRATE` gates web-triggered backfill · `PERFORMANCE_JIRA_STATUS_BACKFILL=true`

---

## 12. Non-functional requirements

- **Security:** permission gate on every route; row-level visibility on every query path; 404 (not 403) for out-of-scope user detail; no internal error leakage; backfill double-gated (admin + ops flag); audit events for visibility changes and backfills.
- **Performance:** never fan out one query per user — batch-fetch issues then group in memory; cache all list/detail builds; clamp `per_page` server-side.
- **Consistency:** quality counts must match the Leaderboard/Bug-Budget reporter counts; DB, history, and live modes must classify identically for the same issue.
- **Resilience:** missing tables/columns degrade to explanatory empty states (§3.6), never 500; unresolved statuses render `"Unknown Status"` + warning log; unresolved person fields render null.
- **I18n/timezone:** all date math in the application timezone; working-day calc excludes Indonesian public holidays when enabled.

## 13. Acceptance checklist (port sign-off)

1. Same request → byte-comparable JSON key sets for admin and non-admin (stripping behaves per §2.3).
2. Fixture issue set reproduces identical `total/in_progress/completed/backlog` task+point numbers, `score`, `kpi_state`, `velocity`, `carry_over_rate` (§6 formulas, §6.4 exclusions, §6.2 attribution incl. QA tester credit).
3. Expected points pro-rate correctly from `expected_sp_per_week` across partial weeks and holiday-excluded days (§7).
4. Visibility matrix: null scope (squad pool + all pool), empty scope, division-only, tribe-only, explicit-IDs, union — team list rows and detail 404s all correct.
5. Pagination/summary ordering: summary + health_counts computed pre-health-filter; pagination totals post-filter.
6. Semester default including previous-semester fallback (§5).
7. Cache version bump on backfill and visibility change invalidates all families.

---

## Appendix A — Current Laravel implementation map

| Concern | Location |
|---|---|
| Routes | `routes/web/dashboard.php:192-199`, `routes/api.php:40-49`, `routes/web/settings.php:94-95` |
| Controller | `app/Http/Controllers/PerformanceController.php` |
| Requests (validation) | `app/Http/Requests/Performance/{DateRangeRequest,PerformanceListRequest,UserPerformanceRequest}.php` |
| Orchestrator | `app/Services/Performance/PerformanceService.php` |
| Team metrics | `app/Services/Performance/PerformanceTeamMetricsBuilder.php` |
| Classification & formulas | `PerformanceMetricDefinitions.php`, `PerformanceWorkflowClassification.php`, `IssueClassificationService.php` |
| Attribution | `PerformanceThroughputAttribution.php`, `PerformanceIssuePersonFieldResolver.php` |
| Dates & durations | `PerformanceIssueDateScope.php`, `PerformanceActualDates.php`, `PerformanceInProgressDuration{Resolver,Calculator}.php`, `PerformanceChartTimeInStatusParser.php`, `PerformanceDurationFormatter.php`, `PointTranslationService.php` |
| Visibility | `PerformanceVisibilityScope.php`, `PerformanceVisibilityCatalogService.php` |
| Cache | `PerformanceCacheService.php` |
| History/live sources | `PerformanceHistoryIssueRepository.php`, `PerformanceLatestHistoryQuery.php`, `PerformanceJiraIssueFetcher.php`, `PerformanceJqlBuilder.php` |
| Backfill | `app/Console/Commands/BackfillPerformanceFromJiraHistoryCommand.php`, `PerformanceHistoryBackfillMapper.php`, `app/Settings/Services/MigrationManagementService.php` |
| Settings UI | `app/Settings/Http/Controllers/PerformanceVisibilitySettingsController.php` |
| Config | `config/performance-metrics.php`, `config/jira.php` |
| Schema | `database/migrations/2026_06_02_*`, `2025_11_13_..._create_jira_table_history_table.php` |
| Views/JS | `resources/views/dashboard/{performance,user_performance_detail}.blade.php`, `resources/js/performance-{dashboard,user-detail}-page.js` |