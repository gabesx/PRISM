# PR #244: production reconciliation (2026-11-19)

Counts only; no names or other personal data.

## Method

1. **App side**: the Projects-tab API (`/api/performance/workload-analysis/projects?year=2026&tribe=…`) of this branch, run locally against `perfprod`, a read-only copy of production taken on 2026-11-19 (a local admin password was set on the copy only). One call for All tribes, one per tribe, one for No tribe.
2. **Independent side**: plain SQL (`scope.sql` logic, no app code) over the same `perfprod` tables, with the app's scope reproduced: latest `jira_table_history` row per issue, **created in 2026** (the form's scope; issues created earlier but updated in 2026 are not on the form), assignee resolved by account id then name, merged accounts folded into their primary, effective tribe = roster tribe, else Jira-user tribe, member employed in 2026 by First Join / Resign Date, issues in an excluded status left out. In Progress hours from `jira_issue_field_events` (status transitions), one stretch per entry into a status containing "progress", open stretches to now.
3. **Snapshot vs live**: the same aggregate SQL was run against **live production** (read-only transaction, `default_transaction_read_only=on`) to show the copy is the same data for this scope.

Identical on both sides: year 2026 (Jakarta calendar), issue scope, member set (visibility: admin, everyone), tribe membership (roster overlay), status rule (name pattern `progress`, configured `["progress"]`), elapsed hours, timezone.

## Results (All tribes unless noted), final, after the stale-history fix

| Check | App | Independent SQL | Result |
|---|---|---|---|
| Issues on the form | 16,595 | 16,595 | identical key sets, every tribe and No tribe |
| In progress now | 177 | 177 | pass, each tribe and No tribe also equal |
| Had In Progress time in 2026 | 13,456 | 13,456 | **pass**, each tribe equal (was 13,471 vs 13,469 before the fix, see below) |
| Unknown history | 185 | 185 | pass (170 never captured + 15 stale histories) |
| Elapsed hours per closed issue | | | max difference 0.005 h (rounding) |
| Tribe + No tribe = All | | | issues, members, hours, man hours, man power all add up |

Open (still In Progress) issues are measured to "now"; the SQL ran earlier in the day, so those drift by the elapsed minutes and are not compared.

### The 3,064-hour difference: what it really was

The earlier explanation ("created straight into In Progress") was **wrong**. The two issues (one Finance, one Operations; created 2026-08-04 and 2026-10-30) were in **To Do** until 2026-11-18 and 2026-11-09. `jira_table_history` has their To Do snapshots; the status history stored in `jira_issue_field_events` has no status change for them because it was **captured on 2026-11-07**, before they moved. With no recorded change the app assumes "still in its first status" = its current status = In Progress, and credited creation to now: 2,573.6 h and 490.7 h, weeks that were spent in To Do.

* Counting from creation is the existing rule **only for a genuinely created-in-progress issue**, i.e. one whose first recorded change leaves In Progress (`inProgressSpan`, "created straight into In Progress"). On production that is 1 issue in the whole history and none in 2026, so the rule is not what produced the figure.
* Same root cause, second shape: 15 issues whose last recorded change put them In Progress but which are Done / Waiting now. The walk keeps the stretch open to now, crediting the days since they really left (the capture sync catch-up is off).
* **Fix (shared rule, `historyIsStale` in `inProgressHistory.ts`)**: a "complete" history gives no figure (n/a, never zero) when (a) its last recorded change was INTO In Progress and the issue is not In Progress now, or (b) it records no status change, the issue is In Progress now, and it was updated after the capture. Both are provably inflated. A history that merely missed a later move is a lower bound, not an inflation, and keeps its figure: 243 such issues exist (last event not In Progress, status differs now); they are reported, not changed.
* Effect on production: 17 issues (2 + 15; 15 of them on the form) move from an inflated figure to n/a; had-time 13,471 → 13,456, unknown 170 → 185; the two worst issues no longer add 3,064 h. The same rule feeds the person form, so it is corrected there too.
* Live production (read-only aggregate, same two shapes): 15 + 2 = 17, identical to the copy.
* Tests: `inProgressHistory.test.ts` "stale history" (the two production shapes, the keep-figure cases, the created-in-progress rule with and without a creation instant).

## Man power and Workload %, independent (`independent-manpower.mjs`)

Recomputed from raw tables (profiles, merges, weekday leave, holidays list from the API's configuration) and the documented rules, with no import of app code: months running, plan and real weekdays, holidays, leave, meetings 3 h, public holiday Taken = whole-year weekday holidays, work hours = one calendar person (261 weekdays x 8 h / 12 = 174 h), man hours = sum of each member's `(project + meetings + holiday + leave) / months`, man power = man hours / 174, Workload % = man power / members, sub total = hours / 11 months. Member project hours are taken from the API (the per-person figure the person form also uses); everything above them is independent.

| Scope | Members (expected man power) | Man hours / month: indep = app | Man power: indep = app | Workload % | Project hours = app | Sub total / month |
|---|---|---|---|---|---|---|
| Commerce | 3 | 207.6 | 1.19 | 39.67 | 0 | 0 |
| Commercial | 22 | 3,050.0 | 17.53 | 79.68 | 14,406.8 | 1,309.7 |
| EM | 4 | 284.2 | 1.63 | 40.75 | 81.0 | 7.4 |
| Finance | 1 | 104.7 | 0.60 | 60.00 | 390.5 | 35.5 |
| Infra | 3 | 433.3 | 2.49 | 83.00 | 2,484.0 | 225.8 |
| Logistics | 2 | 138.4 | 0.80 | 40.00 | 0 | 0 |
| Operations | 29 | 3,433.3 | 19.73 | 68.03 | 14,559.1 | 1,323.6 |
| No tribe | 137 | 9,836.3 | 56.53 | 41.26 | 3,919.5 | 356.3 |
| **All tribes** | **201** | **17,487.8** | **100.50** | **50.00** | **35,840.9** | **3,258.3** |

Tolerance: 0.000 on every figure (max per-member man-hours difference 0.000, months equal for all 201). Tribes + No tribe = All: members 201, man hours 17,487.8, project hours 35,840.9, man power 100.5. Expected man power = members in every scope. My first run differed by 0.7 h per member: my script counted only holidays so far, whereas the documented rule (Public holiday Taken = Expected = the whole year's weekday holidays, including 25 Dec) counts all 13; the script was corrected to the rule, the app was right.

## 177 vs 666

| Rule | Count | What it is |
|---|---|---|
| Name contains "progress" (app's In Progress hours rule, digest uses the same names) | **177** | `In Progress` 167 + `On Progress` 10 (issues created 2026, Jira mirror) |
| Jira status category `indeterminate` (what `classifyStatus` / PRD 6.5 would give) | 666 | adds Waiting for test 202, Waiting for deployment 137, In review 99, Approval 49, Testing, Waiting UAT |

The extra 489 are queue and hand-off stages where nobody is working the issue; they are not what "In Progress hours" measures. **Decision: keep exact-name.** Evidence: the hours rule, `performance.in_progress_status_name_patterns = ["progress"]` and the project digest's `status_in_progress = ["In Progress","On Progress"]` all agree on it.

## Data quality (corrected numbers)

My earlier figures (203 without tribe, 5 with) came from `jira_users.tribe` only. The app overlays the **roster** tribe, so the effective figures are:

| | Count |
|---|---|
| Active Jira users | 208 (7 merged aliases fold into their primary: 201 people on the form) |
| With a tribe (roster, else Jira user) | 66 of 208 (Operations 29, Commercial 22, EM 4, Infra 3, Commerce 3, Logistics 2, Finance 1 on the form) |
| **Without a tribe** | **137 of 201 on the form** (68%) |
| of those, with any 2026 issue | 36; 101 have none |
| Issues held by people without a tribe | 1,916 of 16,595 (11.5%) |
| Workload profiles stored | 13 of 208 |

Effects:
* **Misleading label (fixed in this PR):** 106 of 201 members have no assigned issue in 2026 (101 of them in No tribe). They count at full headcount in man power and Workload %, which is the existing rule; All tribes shows 50.0% for that reason, No tribe 41.3%. A note now says how many members have no issue, and that they still count.
* **Incomplete reporting:** 68% of people are in no tribe, so a tribe view omits them. The "No tribe" option and the note cover this; no tribe assignment was changed.
* **Profiles:** 195 people have no profile, so no First Join / Resign Date: counted as employed all year. For people who joined or left mid-year this overstates their months, but only 13 profiles exist, so this cannot be measured from data; left unchanged and flagged.
* **Unknown history, 185 issues (1.1%)**: 170 have no history-capture row at all (never captured), created April to November; 126 are "To Do", 17 "In Progress", 17 "In review". 15 more are stale histories (above). Their hours are n/a (never zero) and "now" still counts them. A sync gap, not a calculation error.

## Defects found and fixed in this PR

1. At 390 px the Projects tab scrolled sideways (146 px): the two-column grid had no single-column track (pre-existing). Fixed with `grid-cols-[minmax(0,1fr)]` below `lg`.
2. A working-hours choice restored from the browser did not show the In Progress figures until the Hour column was expanded by hand (the person form does). Now automatic, still collapsible.
3. Tribe-coverage notes now say how many members have no issues.
4. Stale status history inflated In Progress hours (the 3,064 h above); now n/a. Shared rule, so the person form is corrected too.

## Not a defect

The epic popup's Escape closes after a 200 ms fade (checked); `ListModal` does not trap focus (shared component, unchanged).
