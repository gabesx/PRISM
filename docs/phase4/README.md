# Phase 4: Capacity & Workload Intelligence

Four stages on top of the merged Phase 3 (Sprint and Release Analytics, `main` at `dbbbb13`):

| Stage | What it adds | Where |
|---|---|---|
| 4A Capacity foundation | Effective-dated memberships, schedules, holidays, leave-aware capacity, adjustments, snapshots | `/performance/capacity`, `src/lib/capacity/*` |
| 4B Workload distribution | Assigned work, WIP, aging, blocked, priority/project/type/status/sprint/squad, concentration, flow | Workload page, **Distribution** tab, `src/lib/workload/*` |
| 4C Forecasting | Deterministic forecast from past sprints and known capacity, what-if scenarios | `/performance/forecast`, `src/lib/forecast/*` |
| 4D Risks | Nine explainable rules, stored risks with acknowledge / dismiss / resolve and an audit trail | `/performance/risks`, `src/lib/risks/*` |

Everything ships **dark**: three switches (below) are OFF, and every risk rule is OFF. Nothing runs on a schedule, nothing is sent to email, Slack or Chat.

## 1. Baseline audit (what existed, what was reused)

| Capability | Status | Reused | Missing | Action taken |
|---|---|---|---|---|
| Available capacity | partial | `person_leave_days` (approved leave), Indonesian holiday list in Settings, roster squad | per-person schedules, hours, effective dating, non-delivery time | New effective-dated tables; leave and holidays reused, not re-entered |
| Workload allocation | implemented | Workload page, `classifyStatus`, `isExcludedStatus`, `isWipExcludedType`, `effectiveSP` | distribution, aging, blocked, concentration, multi-squad | **Extended** the Workload page with a tab; same classification code, no parallel system |
| Sprint demand | implemented (Phase 3) | `loadSprintReport` / `loadSprintList` | per-squad history aligned with capacity | Reused as the forecast history and demand source |
| Team availability | partial | leave, roster | membership over time | `capacity_memberships` |
| Bottleneck detection | partial (KPI Alerts: completion, carry-over, freshness) | KPI Alerts conventions (severity, default OFF, thresholds, minimum sample, "insufficient data") | WIP, blocked, ownership, backlog growth, unassigned critical | New rules, same conventions |
| Forecasting | missing | sprint analytics | engine, scenarios | New |
| Risk indicators | partial | alert evaluations (recomputed, no history) | persisted state, ack, dismiss, audit | `risk_records`, `risk_events` |

Not reused, and why: the KPI Alerts rule registry is a closed union that the Settings → Alerts page rewrites on save, so risk settings live under their own key (`risks.config`) with the **same conventions** rather than inside `alerts.config` where a save from that page would drop them. There is therefore one alert *vocabulary* but two settings documents; see Known limitations.

## 2. Principles

Existing data first; no invented capacity or productivity metric; estimates distinct from observed facts; freshness and completeness visible; visibility enforced in the query; deterministic, testable calculations; no individual ranking; no new dependency; no production change.

## 3. Data model (all additive; migrations `20261119…`, `20261120…`, `20261121…`)

| Table | Purpose | Key rules |
|---|---|---|
| `capacity_memberships` | person ↔ squad share over time | share 1-100; unique (person, squad, valid_from); a person's shares over all squads may not exceed 100 on any day (checked under a per-person advisory lock) |
| `capacity_schedules` | hours per day, ISO work weekdays, holiday region, over time | hours in (0, 24]; no overlapping ranges per person |
| `capacity_holidays` | holidays by region | unique (region, date); region `ID` also reads the Indonesian list already in Settings |
| `capacity_adjustments` | `non_delivery`, `planned`, `override` hours | override requires a written justification (CHECK, ≥ 10 characters) |
| `capacity_snapshots` | saved result per squad and period | unique (squad, period, inputs hash) → idempotent |
| `planning_scenarios` | saved what-if **operations only** | unique (squad, name) |
| `risk_records` | one LIVE record per rule and scope | partial unique index on `dedupe_key WHERE status <> 'resolved'` |
| `risk_events` | every transition and who made it | |

Every planning row has a `source` label and a `version` (optimistic concurrency). History rule: a membership or schedule that is **already in force is not edited in place**; only its end date may change and a new record starts from the new date, so the capacity of past days does not move. Changes are audited (`audit_logs`, category `planning`, before/after, same transaction).

## 4. Capacity formulas (`src/lib/capacity/calc.ts`)

```
available working days = scheduled working days − holidays − approved leave days
available hours        = available working days × scheduled hours per day × squad share
delivery hours         = available hours − explicit non-delivery hours   (never below zero, per day)
allocation %           = planned hours ÷ delivery hours × 100            (null unless honest)
capacity gap           = demand hours − delivery hours                    (null unless both are hours)
```

| Case | Rule |
|---|---|
| Missing schedule | day is **Unknown**: contributes nothing, member counted unknown, squad total marked incomplete, no allocation % |
| Zero capacity | complete squad with 0 hours: flagged `zeroCapacity`, allocation `null` (never ∞ or 0 %) |
| Overlapping or repeated leave | a date is subtracted once; precedence non-working > holiday > leave |
| Part-time | per-person hours/day and weekdays |
| Several squads | shares scale down proportionally above 100 %, flagged; a person is never counted for more than one person-day |
| Joining/leaving mid-period | membership validity applies day by day |
| Override | replaces delivery hours over its range (spread over available days), attributed, justified, flagged |
| Story points | never converted to hours |

Limitations: leave comes from `person_leave_days` as recorded (no HRIS); weekend work needs a schedule that includes the weekday; unknown days count calendar days.

## 5. Workload distribution (`src/lib/workload/*`)

| KPI | Formula | Source | Interpretation | Limitation |
|---|---|---|---|---|
| Active issues | issues not done and not cancelled, once each | `jira_issues` | assigned volume | not effort |
| WIP | active in-progress issues excluding WIP-excluded types | same classification as Workload | started work | status mapping dependent |
| Story points | recorded effective SP; missing counted separately, never as 0 effort | `effectiveSP` | planning size | unestimated work |
| Aging | days since **creation** | `created_date` | how long work exists | not time in status |
| Blocked | Blocked status or unfinished "blocks" link; **null (Unknown) if neither signal exists** | statuses, `jira_issue_links` | possible blockage | Flagged field not captured |
| Concentration | largest person's share of squad WIP; hidden under 5 WIP issues | derived | coordination dependency | not a performance measure |
| Backlog accumulation | open count rose in each of the last 4 weeks and by ≥ 3 | created/resolved dates | work arriving faster than leaving | date-based; done-without-resolution left out |
| Allocation indicator | only from **planned hours** vs known delivery hours (>100 % over, <50 % under) | capacity | plan vs capacity | `Unknown` otherwise; no story-point-to-hour ratio exists anywhere |

Each issue counts once and in exactly one squad (the assignee's largest membership share on the as-of date, else roster squad). People are ordered by id, never by load. Not available: *planned vs actual hour allocation* (Jira worklogs are not synced) and per-status historical WIP trends.

## 6. Forecast methodology and confidence (`src/lib/forecast/engine.ts`)

Method: **throughput per delivery hour**. For each past sprint with complete history and fully known capacity, rate = delivered points ÷ delivery hours. The lowest, median and highest rate over the sample are the *low / typical / high* scenarios; expected completable points = target delivery hours × rate. The output stays in **story points**. There are **no confidence intervals**. It refuses (`insufficient_data`, with reasons) when fewer than 3 comparable sprints exist, or the target capacity is unknown/incomplete/zero, or demand is unknown.

Confidence score (max 6): sample size (≥6 → 2, 3-5 → 1) + stability (coefficient of variation ≤ 25 % → 2, ≤ 50 % → 1) + Jira data ≤ 48 h old (1) + every sprint rebuilt from the full changelog (1). ≥ 5 high, 3-4 medium, ≤ 2 low, otherwise `insufficient_data`. Outlooks: fits all scenarios / fits typical / needs best case / exceeds all. Carry-over outlook applies past carry-over shares as a range. A forecast is reproducible for a pinned `asOf`.

Scenarios (person unavailable, add engineers, allocation change, scope %, defer work, dependency delay) are applied to **in-memory copies** and recalculated by the same engines; only the operations can be saved, never a change to a planning record. Reset = run with no operations.

## 7. Risk rules (`src/lib/risks/engine.ts`)

Every rule is OFF by default, runs only when enabled **and** its data exists (otherwise result `unknown`, never green) and reports the rule, measured value, threshold, evaluation period, scope, freshness, evidence (issue keys only) and an advisory next step.

`excessive_wip` · `aging_blocked_work` · `capacity_shortfall` · `concentrated_ownership` · `persistent_carry_over` · `high_priority_backlog_growth` · `repeated_scope_increase` · `unassigned_critical_issues` · `stale_source_data`. **Unsupported, listed with reason:** `long_review_wait` (no review timestamps in SCM data).

Severity: informational (≥ 80 % of limit), warning, critical (configured, or fixed by the forecast outlook), unknown. Lifecycle: raised → updated in place (one live record per rule and scope, enforced by a partial unique index) → acknowledged / dismissed (reason required) / resolved (system on a clear evaluation, or manually); a recurrence opens a new record. Unknown or approaching evaluations never close a risk. Evaluation happens **only on an explicit request**; viewers who cannot see everyone get a live, unsaved preview because stored risks describe whole squads.

## 8. Authorization

All capabilities also require `access_performance`; data is further limited to the viewer's visibility scope at the query.

| Capability | admin | manager | supervisor | user |
|---|---|---|---|---|
| `capacity.view_squad` (aggregates, workload, forecast, risks list) | ✔ | ✔ | ✔ | ✘ |
| `capacity.view_individual` (names, schedules, leave days, per-person allocation) | ✔ | ✔ | ✘ | ✘ |
| `capacity.edit` | ✔ | ✔ | ✘ | ✘ |
| `capacity.override` | ✔ | ✘ | ✘ | ✘ |
| `capacity.snapshot` (also requires an unrestricted viewer) | ✔ | ✔ | ✘ | ✘ |
| `forecast.run` | ✔ | ✔ | ✔ | ✘ |
| `forecast.save_scenario` | ✔ | ✔ | ✘ | ✘ |
| `risks.view` | ✔ | ✔ | ✔ | ✘ |
| `risks.manage` (also requires an unrestricted viewer) | ✔ | ✔ | ✘ | ✘ |
| `workforce.scenario` (Workforce Analysis what-if; in memory only, nothing saved; see `docs/workforce-analysis.md`) | ✔ | ✔ | ✘ (grant `workforce_scenario`) | ✘ |
| Risk settings (`manage_settings`) | ✔ | ✘ | ✘ | ✘ |

Per-user grants use the existing `extraPermissions` (for example `capacity_override`). Existing roles, permissions, Test Completion Report access and Phase 3 policy are untouched. Restricted viewers: a person outside scope is indistinguishable from one that does not exist (404); squad totals use only visible people and say so; squads under 3 members show no figure without individual access; filter options and drilldowns derive from visible issues; the `engineer` filter is ignored without individual access; no shared cache is used (responses are `private, no-store`, enforced by a test); stored risks, snapshots and saved scenarios are re-filtered or withheld per viewer.

## 9. Feature flags and operations

| Setting (Settings → General → Capacity & planning) | Default | Effect |
|---|---|---|
| `planning.capacity_enabled` | off | Capacity page, Workload Distribution tab, their APIs (404 when off); menu entry hidden |
| `planning.forecast_enabled` | off | Forecast page and API |
| `planning.risks_enabled` | off | Risks page and API |
| `risks.config` (Risks page, admins) | all rules off | which rules evaluate, thresholds, severities |

Background processing: **none added.** Evaluations, forecasts and snapshots run only when someone asks; the Jira sync is unchanged. Monitoring: the `audit_logs` rows with `category = 'planning'` (`capacity.*`, `forecast.scenario.*`, `risk.*`, `risks.config_changed`), `risk_events`, Data Health freshness (the `stale_source_data` rule reads the same Jira write time).

## 10. Migration plan, deployment, rollback

1. Review and merge the Phase 4 PR (not done as part of this work).
2. Run `prisma migrate deploy` (three additive migrations; no existing table or row changes; no backfill).
3. Deploy with all switches OFF; confirm menus unchanged and Phase 4 URLs show "switched off".
4. Seed explicit planning inputs (memberships, schedules, holidays) through the Capacity page, with source labels; there is **no automatic import** of personnel data. Until a person has a schedule their capacity is Unknown.
5. Turn on `planning.capacity_enabled`, verify, then forecast, then risks; enable individual risk rules one at a time and run an explicit evaluation.

Rollback: switch the three flags off (instant; data kept). Full removal: drop `risk_events`, `risk_records`, `planning_scenarios`, `capacity_snapshots`, `capacity_adjustments`, `capacity_holidays`, `capacity_schedules`, `capacity_memberships` in that order; nothing else references them. Recovery of a mistaken edit: the `audit_logs` before/after states and `risk_events` hold the previous values; an in-force membership/schedule is never overwritten, only end-dated.

## 11. Known limitations

- Risk settings live under `risks.config`, not inside the KPI Alerts document, and are edited on the Risks page, not Settings → Alerts.
- The Capacity screen has a weekly **heatmap** (people by week; squad totals only for viewers without individual access, small groups hidden) from `GET /api/performance/capacity/weekly`. It shows available days and delivery hours, never converts story points, and does not rank people. The Workload Distribution page does not embed it yet.
- **All squads** (Capacity screen, `squad=__all__`, constant `ALL_SQUADS` in `src/lib/capacity/allSquads.ts`; reserved, so it cannot be created as a membership squad name). Each squad the viewer can list gets the normal single-squad calculation, so the same visibility and small-group rules apply per squad; overall figures are the **sum** of the per-squad available days/hours, non-delivery and delivery hours (already weighted by each person's share of time, so a person split 50/50 counts once). Members are distinct people (worst schedule status wins). Overall `complete` is false if any squad is incomplete, a squad is hidden as too small (hidden squads add nothing to any total), or more than 60 squads exist (only the first 60 alphabetically are computed, 4 at a time). Planned hours, allocation and capacity gap are per-squad and are not aggregated. Squads are alphabetical, never ranked. Editing, the calendar, snapshots and history stay per squad. The response carries the aggregate under `all`; `capacity/weekly?squad=__all__` returns one squad-total row per squad; `capacity/periods?squad=__all__` lists sprints with no squad filter. A roster squad literally named `__all__` is not offered.
- Workload filters travel as repeated query parameters (`?priority=A&priority=B`), so values with commas work. Old bookmarks that joined values with commas load as one literal value.
- Issue drilldown is paged on the server (default 50, max 100, ordered by issue key) with a total computed after visibility scoping.
- Saved scenarios store a versioned target (sprint or dates, demand, as-of) inside the existing `planning_scenarios.target` JSON; scenarios saved without one read as "target not saved" and restore only their operations.
- The scenario people picker searches only people the viewer may see and returns id and name only (no emails). The `%` and `_` characters in a search act as SQL wildcards, still within the viewer's scope.
- Saved-scenario sprint visibility is checked against the newest 200 sprints visible to the viewer.
- Long review-wait detection (no review timestamps) and hour-based utilisation (no reliable worklog hours) are deliberately unsupported.
- Component tests render with `react-dom/server` and test pure logic; there is no DOM test library (none was added). Interactions are covered by browser checks that were run outside the repo.
- Blocked, aging and WIP rely on status mapping and creation dates (see §5); no review-wait rule.
- Capacity inputs are entered by hand; no HRIS or calendar integration was assumed or built.

## 12. Future enhancements

CSV bulk import of schedules/holidays with a dry run; scheduled risk evaluation (needs approval); notification channels through the existing alert settings (needs approval); worklog ingestion for hour-based utilisation; Jira Flagged and review-event capture.

## 13. Acceptance checklist

- [x] Migrations apply on a clean database and replay with no drift
- [x] Capacity formulas match the table in §4, unknown ≠ zero
- [x] Past capacity unchanged after a schedule or membership change
- [x] Restricted manager sees no hidden person, issue, squad or aggregate (API, drilldown, options, snapshots, scenarios, risks)
- [x] Every override, planning edit and risk transition is attributable and audited
- [x] Forecast reproducible for a pinned date; `insufficient_data` stated, not smoothed
- [x] Scenarios change no planning record
- [x] Risk rules deterministic at their boundaries; missing data → unknown; no duplicate live records
- [x] All switches and rules default OFF; no notification or scheduled job added
- [x] Type-check, lint, build, unit, real-database and browser checks recorded in the PR with results and skips

Evidence for the checklist is in the pull request description (test results, migration replay and drift check, browser checks) and `docs/phase4/screenshots/`.
