# Workload Trend Analysis (Workload Analysis -> Projects tab)

Code: `src/lib/performance/workloadTrend.ts` (pure, tested), `workloadFilters.ts` (URL), `src/components/performance/WorkloadTrendSection.tsx`, `WorkloadTrendChart.tsx`, `MultiPick.tsx`.
Browser regression: `scripts/browser/workload-trend.mjs`. Visible to admins and managers only (same rule as Capacity and effort, PR #245).

## Formula (one, built from existing pieces)

`Utilization(engineer, month) = Observed In Progress hours / Available project capacity hours x 100`

| Part | Definition | Reuses |
|---|---|---|
| Numerator | de-duplicated union of the engineer's issues' In Progress intervals, clipped to the month, employment and today, in the page's working-hours mode, recorded leave days left out; issues with complete status history only | `observedUnionHours`, `effortViewOf`, `hasKnownHistory` (so PR #244's stale-history rule applies) |
| Denominator | month's working days (weekdays - red-day holidays - recorded leave, First Join..Resign Date, to today) x (8 - 3) h | `workSummary`, `projectCapacityHours` |

The month figure equals the person form's "Observed time coverage" cut per month (a test pins this). Not comparable (N/A with reason) when the working-hours choice is elapsed, holidays are counted, cuti bersama is skipped or the custom window is invalid.

**Planned effort is not used.** Jira keeps no planned dates, so story points cannot be placed in a month; `docs/workload-capacity-effort.md` section 3 rules allocation out and none is invented.

## Metrics (numerator / denominator)

| Metric | Definition |
|---|---|
| Average | mean of the monthly % of complete months with a figure (N/A months excluded) |
| Peak / Lowest month | max / min of those months |
| Months > 100% | those months above `OVER_CAPACITY_PCT` (100, shared with the distribution module) |
| Months with capacity left | those months at or below 100% |
| Trend | least-squares slope (pp/month) over those months; named only with >= 4 months, |slope| >= 2 pp, R^2 >= 0.25, else Stable (`TREND_RULE`) |
| Data coverage | months with a figure / complete months employed |
| Team line | sum of hours / sum of capacity of engineers with a figure that month |
| Squad insight | sum of hours / sum of capacity over its engineers' counted months |
| Bands | above 100 "High recorded utilization", 50-100 "Within available capacity", below 50 "Available capacity" (`UNDER_CAPACITY_PCT`) |

The current month (to date) is drawn hollow and kept out of averages, peaks and trends; future months are shaded and not plotted.

## N/A, never 0

not employed, no capacity (all holidays/leave), no issues in scope, every issue's history incomplete or stale, working-hours choice not comparable. A real 0% is an engineer with known-history issues and no In Progress time that month.

## Filters

| Filter | Where | Effect |
|---|---|---|
| Year, Tribe, Squad | server (existing) | engineers and issues of the selection |
| Engineer (`?engineer=1,2`) | server, intersected with the visible selection | the whole form: summary, project table, members, trend |
| Project (`?project=A&project=B`) | page, no request | trend numerator and project table only; **capacity is never narrowed**, so a project's % is its share of the same capacity and compares with the overall one; the summary panel keeps all projects |

Existing parameters (`tab`, `year`, `tribe`, `squad`, others) are preserved. Tribe/squad changes clear the engineer choice.

## Limits

Only issues created in the year are in scope (lower bound). In Progress time is not logged effort. Anything in elapsed mode is N/A.
