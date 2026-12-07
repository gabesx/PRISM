# Bug Budget dashboard (ported from Momus)

`/bug-budget` in the Quality menu, plus `/bug-budget/[key]` (issue detail). It reads Performance's own Jira data (`jira_issues` and its
dimension tables) and the budgets/multipliers saved under **Settings > Atlassian > Bug budget**. No second issue table, no second sync, no
dependency on Momus. Momus's code and data are untouched.

## Feature inventory (every Momus feature, and where it is here)

| Momus | Performance |
|---|---|
| Header: title, "Open Bug Summary", "Open Defect Summary", Settings, Columns, Export CSV | `DashboardHeader` (Settings link only for `manage_settings`) |
| 6 stat cards (Total, Open, Closed, Open Critical/Major, Recent 30d, Avg Age); five are drill-downs | `StatCards`, `applyStatCardPatch` |
| Scope banner "N of M records" + "View all" | `ScopeBanner` |
| Severity breakdown bars with optional AC / priority detail | `SeverityPanel` |
| Filters: Project, Status, Status Category, Issue Type, Issue Group, Reporter, Year, Quarter, AC Related, Assignee, Date From/To, Age presets, Show all types, Include excluded projects, Not Done | `FilterPanel`, `parseBugBudgetFilters`, `applyFilters` |
| Issues table: column set, header sort, sort menu, per-page 25/50/100/Export all, search, pagination, NEW/age badges, row opens Jira, empty/loading states | `IssuesTable` |
| Columns modal (choice remembered in the browser) | `ColumnVisibilityModal` |
| Open Bug Summary / Open Defect Summary modals: year, exclude statuses, "Need Attention" cards with budget bars, "Empty Issue" chips, per-project issues by severity, traffic-light legend | `SummaryModal` |
| Issue detail page | `/bug-budget/[key]` (`IssueDetail`) |
| CSV export of the full filtered set with Bug Cost | `/api/bug-budget/export/csv` |
| Filter state in the URL, Back/Forward | the URL is the state (`useSearchParams`) |
| Settings: Project Budget & Mapping, Bug Cost Multipliers | already ported (settings PR #190); the dashboard reads them |

## Data mapping (Momus `bug_budget` column -> Performance)

| Momus field | Performance source |
|---|---|
| `jira_key`, `summary`, `parent`, `epic_name` | `issue_key`, `summary`, `parent_key`, `parent_summary` |
| `project` | the issue key's prefix (the Jira project key, what the mappings are keyed by) |
| `priority`, `severity_issue`, `status`, `issue_type` / `final_issue_type` | the dimension tables' names |
| `status_category`, `is_open` | Jira status category (`new`/`indeterminate`/`done` -> To Do/In Progress/Done); closed only when Done; missing -> open |
| `reporter`, `assignee_final`, `tested_by`, `owner` | the `jira_users` names (assignee, tester, owner) |
| `created_date`, `created_year`, `quarter` | `created_date`, derived on the Jakarta calendar |
| `end_date` / `resolved_date` | `resolution_date` |
| `defect_age_days` | business days (Mon-Fri, Jakarta, configured public holidays via Settings), created -> resolution or now |
| `ac_related_labels` | the existing AC-label classification (`classifyAc`: Settings > AC-related labels) |
| bug / defect groups | Settings > Jira issue types (`bugIssueTypeNames`, `defectIssueTypeNames`) instead of Momus's hardcoded list |
| `labels`, `service_feature`, `story_points`, `updated_at` | `labels`, service, story point, `updated_date` |
| not stored in Performance | `due_date`, `actual_end` (Complete Date), `sprint`: blank in the table/CSV |

## Calculations (identical to Momus; proven by the parity run below)

cost = priority weight x severity weight (lower-cased names, unknown/missing -> 1); budget by team name (exact match, default 100) against the
cost of that Jira project; remaining = max(0, budget - cost); usage = round1(cost/budget x 100), 0 when the budget is 0; traffic light from the
remaining budget (0 dark; <=14 danger; <=24 warning; <=85 warning; else safe); projects sorted by remaining ascending then cost descending.

## Deleted issues

Issues an administrator confirmed deleted (`jira_deleted_at`) and archived rows (`deleted_at`) are excluded **in the query**, so the cards,
severity panel, table, filter options, both summaries, the CSV and the detail page all use the same set (the detail page answers 404). An
issue that is only "potentially deleted" (reported missing once, not confirmed) still counts until an administrator decides, exactly as in the
Defect Tracker. The number of excluded issues is shown ("N issues confirmed deleted in Jira are not counted"). Momus has no such concept.
The reconciliation workflow itself is unchanged.

## Squad / project ownership

Performance has no Jira-project -> squad data: "squad" is a label on people (roster), not on issues. So the budget model is Momus's: a
Jira project maps to **one** team name (Settings), a team name has a budget, and the dashboard shows each Jira project against its team's
budget. As in Momus nothing is pooled: two Jira projects mapped to one team name each show the team's full budget against their own cost.
Projects with no mapping, or whose team has no budget, are shown with the default 100 and are **flagged** ("Not mapped to a team name",
"No budget set for this team") instead of being silently assigned. A project belonging to several squads cannot be represented; that is
unresolved and would need a product decision plus a model.

## Intentional differences from Momus

1. Data source is `jira_issues` (above); project key = issue-key prefix; bug/defect groups are configurable.
2. **Bug fixed:** Momus's Date From / Date To compare `Number(<ISO string>)` (NaN) so they match nothing; here they are inclusive Jakarta days.
3. **Bug fixed:** the Quarter filter offers Q1..Q4 but rows hold "Q1 2026", so Momus's equality never matches; here "Q1" matches every Q1.
4. "Filters (N)" and the scope banner do not count the implicit bug/defect scope (Momus shows 1 filter and "N of N" with none chosen).
5. Pre-2024 ages: Momus uses the last sprint's complete date; sprint dates are not stored here, so the resolution date (else 10) is used.
6. Confirmed-deleted exclusion and the unmapped / no-budget flags (above).
7. Costs are displayed with at most 2 decimals (the API returns the exact value).
8. Detail page is by Jira key (Momus: numeric id); the table adds a "details" link (Momus's rows only open Jira).
9. Momus's summary reads project keys from its table; here from the loaded rows (same behaviour; the unused `resolveAllProjectKeys` union was not ported).

## Parity matrix

Evidence: `scripts/parity/bug-budget-parity.ts` runs Momus's **actual** domain code and this port on identical generated fixtures
(`MOMUS_DIR=<Momus checkout> npx tsx scripts/parity/bug-budget-parity.ts`; not part of CI). Result: **7,274 comparisons, 0 mismatches**.
It found one real omission in the first version of this port (the In Progress / Testing / Waiting-for-test status colours), now fixed.

| Area | Status |
|---|---|
| Cost formula, defaults, normalization and fallback (3,200 + 3 cases) | **Fully matched** |
| Budget remaining / usage % / traffic-light thresholds (2,518) | **Fully matched** |
| Open Bug / Open Defect summaries: budgets, mappings, year, excluded statuses, ordering (120) | **Fully matched** (plus extra flags) |
| Stats, severity breakdown, AC split, 30-day window (80) | **Fully matched** |
| Filters, search, sort, paging, per-page cap (600 random combinations) | **Fully matched**, except Date From/To and Quarter |
| Stat-card drill-downs incl. the Jakarta 30-day boundary (500) | **Fully matched** |
| Badge colours (223), CSV headers/order/escaping/cost (30) | **Fully matched** |
| Date From/To, Quarter, filter count, pre-2024 age, deleted exclusion, data source | **Adapted intentionally** (above) |
| UI layout and interactions | **Checked in a real browser** (42 checks, below); not compared pixel-for-pixel with Momus |
| Numbers on production data | **Not verified**: Performance and Momus hold different records; no production data was read or changed |
| Dark theme | **Not applicable**: Performance's pages have no dark-mode styling (none of its components use it); the new pages match the existing light shell |
| A project belonging to several squads | **Blocked**: no data model for it (see Squad / project ownership) |

## Rollout

No migration. Merge and deploy as usual. After deploy:
- **Custom roles** (e.g. the seeded Leads) do not see the new menu item until Bug Budget is ticked for them in Settings > Roles & Access, like
  every page added after those roles were seeded. Admin/manager/supervisor/user see it by default; every route needs `access_performance`.
- Until budgets/mappings are saved in Settings, every project shows the default budget 100 and the "Not mapped" flag.
Rollback: revert the deploy (no data was changed). Hiding the page without a deploy: Settings > Features.
