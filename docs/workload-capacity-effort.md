# Workload Analysis: capacity, planned effort and observed In Progress duration

Calculation contract for the "Capacity and effort" panel (person view) and the epic popup. Code: `src/lib/performance/capacityEffort.ts`
(pure, tested), `src/lib/performance/workloadAnalysis.ts` (the existing form definitions it builds on), `src/lib/performance/workingHours.ts`
(window, lunch, holiday arithmetic). **No existing definition or checklist figure was changed** (pinned by a test, section 9); the new metrics
are computed beside the form's, from the same inputs. The owner's decisions on the mismatch register are recorded in section 7.

**Observed In Progress duration is historical status time, not logged effort.** It is how long issues sat in an In Progress status. There is no
time-tracking data; nothing here is called "actual effort" or "hours worked".

## 1. The existing checklist, from the data model

Constants (hard-coded in `workloadAnalysis.ts`, **not** settings; added with the workload release of 2026-11-15, commit `61aca8a`):
`WORK_HOURS_PER_DAY = 8`, `MEETING_HOURS_PER_DAY = 3` (hours of a working day that go to meetings and come off project work),
`EXPECTED_LEAVE_DAYS_PER_YEAR = 16`, `WORK_HOURS_PER_MONTH = 176`. The **5 h per working day is an existing business rule** (8 − 3), the one behind
the form's "Available for project works" Expected figure; the new capacity reuses it. Future configurability is documented separately
(`docs/workload-hours-configurability.md`).

Inputs: the editable public-holiday list (`performance.indonesian_holidays`, `performance.use_indonesian_holidays`; red days = the list minus the
`CUTI_BERSAMA` set, so cuti bersama is a working day that people take leave on), the person's leave dates (`loadLeaveDaysInRange`, weekdays, any
reason), First Join / Resign Date (profile), story points × hours per point from the template (`hoursPerStoryPointFor`, by year era), and typed
per-epic overrides (`projectEntries[row.key].hour`).

Every checklist line has an **Expected** (the plan) and a **Taken** (what has happened) value:

| Line | Expected (the plan for the whole employed year) | Taken (so far) |
|---|---|---|
| **Work Hours Total** | every weekday of the year × 8 h (261 days = 2,088 h); in the "excluded" basis only working days × 8 h | weekdays so far × 8 h (231 days = 1,848 h) |
| **Available for Project Works** | `expectedWorkingDays` × 5 h, where expectedWorkingDays = weekdays − red-day holidays − 16 expected leave days (232 × 5 = 1,160 h) | **the hours on the PROJECT BASIC rows**: story points × hours per point, or the typed override per row (`hoursTaken` = 942 h). This is the *planned effort*, not capacity |
| **Meetings (working days)** | expectedWorkingDays × 3 h | realWorkingDays × 3 h, realWorkingDays = weekdays so far − holidays that fell − leave taken (204 × 3 = 612 h) |
| **Public holiday** | red-day holidays on a weekday in the plan (13 days = 104 h) | the same (calendar-fixed, so Taken = Expected, even for holidays still to come) |
| **On leave** | 16 days × 8 h | leave days recorded so far × 8 h |
| **Total Man Hours per Month** | (available + meetings + holiday + leave) ÷ plan months (= 174) | (**project hours (planned effort)** + meetings taken + holiday + leave) ÷ months running (161.6). The Taken value contains the planned effort; it is not a gross capacity |
| Total Work Hours per Month | Work Hours Total ÷ plan months (174) | Work Hours Total taken ÷ months running (168): the gross, per month |

## 2. The new definitions

| Metric | Definition | Source |
|---|---|---|
| **Available project capacity** | `realWorkingDays × (8 − 3)` over the period `[from, to]` | `workSummary`: from = First Join or 1 Jan; to = Resign Date, today or 31 Dec, whichever is first; weekdays − red-day holidays that fell − recorded leave |
| **Planned effort** | story points × hours per point, **or the typed override of an epic row**, for every issue created in the year, open or done | `projectRowHours` (the form's own function; its sum is the form's "Available for project works" Taken). **Unchanged** |
| **Observed In Progress duration, summed** | the issues' In Progress time added up, clipped to the period, counted in the selected mode, recorded leave days left out | stored status history (`inProgressSpans`, `inProgressWeekdaySegments`) |
| **Observed In Progress duration, de-duplicated** | the union of the issues' intervals: a moment counts once however many issues were open | same, merged (`mergeRanges`) |
| **Completed issue** | done by the app's rule (`classifyStatus`, PRD §6.5), created inside `[from, to]`, not resolved after `to` when Jira says when, with known history, with story points, with all its In Progress time inside the period, in an epic without a typed override | `ProjectIssue.done / createdDate / resolvedDate / inProgressSpans` |
| Observed hours per point | summed duration of the completed issues ÷ their story points | |
| Estimate variance % | (summed duration of the completed issues − their story points × hours per point) ÷ the same planned, × 100 | |
| **Planned demand ÷ capacity** % | **all** planned effort (open issues and typed overrides included) ÷ capacity × 100. A *planning comparison*, not utilisation | section 4 |
| **Completed planned effort ÷ capacity** % | planned effort of done issues created inside the period (typed overrides not included) ÷ capacity × 100. *Completed estimated demand*, not work performed; not productivity, not utilisation | section 4 |
| Observed time coverage % | de-duplicated duration ÷ capacity × 100, **only when observed follows capacity's rules** (section 5). Separate from the two above: it rests on status history, they rest on estimates | |

## 3. What the issue dates support (and do not)

Measured on the local production snapshot (person 702, 514 issues in scope):

| Date / field | Reliable? | Evidence |
|---|---|---|
| `createdDate` | Yes | present on every issue; it is the scope key (PRD §6.12: an issue is in the form's year by **creation date**) |
| Resolution date | **No**, as a completion marker | 507 issues are Done; **343 of them (68%) have no resolution date** (Jira leaves it empty on most Done issues). It is used only as a check when present (resolved after the period ended) |
| Status (done) | Yes | the app's own rule, the one throughput uses |
| In Progress intervals | Yes for duration | known for 512 of 514 issues; a "left In Progress" date is not a completion date |
| Planned / due date, planned period | **Does not exist** | `jira_issues` keeps no due date or planned period |
| Sprint membership | Not used | 191 of 533 issues have one (36%), and membership is not an allocation of points (issues carry over between sprints) |

So the data support exactly one placement in time: **a done issue created inside the period did all its work inside it** (it began after the period
started and is finished now). They do **not** support allocating the effort of an issue that is not done, or a typed override that covers a whole epic, to
any period or part of one. **No allocation rule is invented**: such effort is shown as "not completed", kept out of Completed planned effort and of the variance, and included in Planned demand only as a whole, with a warning and without apportionment.

The form's scope is by creation date, so **only issues created in the year are included**: work done in the period on an issue created earlier is not
visible, and every observed figure is therefore a lower bound (stated on the page).

## 4. Planned effort, planned demand and completed planned effort

Planned effort is the form's figure, unchanged (the full effort of every issue created in the year, open or done). It is shown with a breakdown that adds up to it:
**completed within the period** (done issues created in it), **not completed** (everything else without an override) and **typed override** (whole epics).

Two planning comparisons are shown, both over the same capacity, clearly different:

1. **Planned demand ÷ capacity** = total planned effort ÷ capacity. It includes incomplete issues and manual overrides, so it is the full planned demand set against the capacity of the period.
   It is a **planning comparison, not actual utilisation**. Because part of that effort cannot be tied to the capacity period (below), a warning says so whenever it applies
   (`plannedNotPeriodAligned`); the percentage is still shown. **No proportional allocation is applied**: the planned effort is not scaled, apportioned or time-weighted.
2. **Completed planned effort ÷ capacity** = planned effort of the done, period-eligible issues (done, created inside the period, not resolved after it) ÷ capacity. It is **completed
   estimated demand, not work performed**, and is not productivity or utilisation. Typed overrides are not in it (an override covers a whole epic and cannot be classified issue by issue),
   nor are open issues. It is never above planned demand.

The reporting-period caveats are warnings, not silent suppression:
* `plannedNotPeriodAligned`: the planned effort includes issues that are not done and/or typed overrides, which have no planned dates (section 3).
* `periodNarrowerThanScope`: the capacity period is shorter than the days the issues come from (First Join after 1 Jan, or a Resign Date before today), so planned demand includes issues created outside the days capacity covers.
* `plannedDemandOver100`: planned demand above capacity, worded as a planning signal, not a judgement of performance.

Both percentages are independent of the selected In Progress mode, holiday and cuti bersama choices (those affect only observed duration). For person 702: planned effort 942 h, completed 927 h
(497 issues), not completed 15 h (7 issues), capacity 1,020 h: **planned demand 92.4%** (942 ÷ 1,020) and **completed planned effort 90.9%** (927 ÷ 1,020), with the `plannedNotPeriodAligned` warning.

## 5. Holidays, cuti bersama, leave, elapsed

* **Capacity** always leaves out red-day public holidays and recorded leave; cuti bersama is a working day unless leave was recorded on it.
* **Observed duration (working modes)** follows the same rules for the comparisons: recorded leave days are always left out (capacity has no hours on them),
  "Skip public holidays" leaves red days out, and cuti bersama is counted unless "Also cuti bersama" is ticked. A date in several lists is left out once.
* **Observed time coverage is shown only when those rules equal capacity's**: a working mode, public holidays skipped, cuti bersama not skipped, and a valid window.
  Otherwise it is **suppressed with the reason**: holidays counted (observed includes days capacity excludes), cuti bersama skipped (capacity treats it as working), invalid
  custom window, elapsed, no period, no capacity. The durations themselves are still shown.
* **Elapsed mode is 24/7 wall-clock time.** It is shown (labelled "elapsed") but never produces a coverage percentage and never triggers the above-capacity warning.
* The legacy per-issue figures (the epic popup's "In progress (working)" column, the form's In Progress subtotal) keep using the page's own selector, are **not** clipped to the
  period and do not skip leave days: they are unchanged. The new comparisons use period-clipped intervals.

## 6. Every displayed percentage, audited

| Percentage | Numerator | Denominator | Shown when | Compatibility and caveat |
|---|---|---|---|---|
| Planned demand ÷ capacity | all planned effort (issues created in the year, open or done, typed overrides) | capacity over `[from, to]` | a period and capacity exist | A planning comparison. Planned effort is **not** time-boxed to `[from, to]`: warned (`plannedNotPeriodAligned`, `periodNarrowerThanScope`) and never apportioned |
| Completed planned effort ÷ capacity | planned effort of done issues created in `[from, to]` | capacity over `[from, to]` | a period and capacity exist | Same period (done + created in it); estimated demand of completed issues, not work performed |
| Observed time coverage | de-duplicated observed duration | capacity over `[from, to]` | working mode, holidays skipped, cuti counted, valid window | Same period (clipped), same exclusions (holidays, leave, cuti), same working-hour mode; otherwise suppressed with the reason. **Population: only issues created in the year, so a lower bound** |
| Estimate variance (person and epic) | summed duration of completed issues | their planned effort | at least one completed issue, planned > 0 | Same issues on both sides; completed = final duration; period-contained; elapsed labelled "elapsed" |

The three capacity percentages stay separate metrics: two rest on estimates (story points × hours per point, or typed hours), one on historical status duration. Observed hours per point is a
ratio, not a percentage, over the same completed set as the variance.

## 7. Mismatch register and the owner's decisions

| # | Mismatch | Decision and behaviour | Alternatives left open |
|---|---|---|---|
| M1 | The form's "Available for project works" **Taken** is the planned effort, not capacity | **ACCEPTED.** Capacity = real working days × the existing 8 − 3 = 5 h rule | Use the plan's Expected (1,160 h for 702) |
| M2 | "Total man hours per month" **Taken** contains the planned project hours | Shown only as secondary context, labelled as including planned hours | Hide it |
| M3 | Expected covers the whole year; observed exists only up to today | Capacity is year-to-date, matching observed | Pro-rate to the full year (speculative) |
| M4 | Overrides are per epic, not per issue | **ACCEPTED.** Planned effort and the breakdown show the typed hours; the epic leaves the variance and hours per point; exclusion counts shown | Spread the override over the epic's points (invents a split) |
| M5 | Legacy per-issue durations are unclipped | **ACCEPTED.** Legacy fields untouched; every new comparison uses period-clipped intervals | Clip the legacy figures (changes shipped numbers) |
| M6/M7 | Holiday, cuti bersama and leave treatment differed between capacity and observed | **ADJUSTED.** Observed leaves recorded leave days out (as capacity); coverage is suppressed with a warning whenever holidays are counted or cuti bersama is skipped, or the mode is elapsed | Auto-align the selector (overrides the user's choice) |
| M9 | Planned effort is not time-boxed | **ADJUSTED, twice.** Planned effort preserved. First version suppressed the load unless all planned effort was in the period; **final (2026-11-19): two separately labelled planning comparisons, Planned demand ÷ capacity (all planned effort, with a warning when it cannot be tied to the period) and Completed planned effort ÷ capacity (done, period-eligible issues).** The data support only "done + created in the period" (section 3); no allocation rule invented | A tolerance; apportioning open effort by elapsed time (rejected: invents an allocation rule) |
| M10 | The form's Public holiday **Taken** is the calendar-fixed 13 days while `realWorkingDays` uses the 12 that fell | **ACCEPTED.** Existing row unchanged | Align Taken to the holidays that fell |
| M11 | 8 h / 3 h / 16-day rules are constants | **ACCEPTED TEMPORARILY.** Unchanged; future configurability documented separately | see `docs/workload-hours-configurability.md` |
| M12 | Jira's resolution date is empty on most Done issues | Completion uses the done status (PRD §6.5); the resolution date is only a check | Backfill resolution dates from status history (a data change, not made) |
| M13 | The form scopes issues by creation date | Stated on the page; observed figures are lower bounds | Include issues created earlier that were In Progress in the period (a scope change for the whole form) |

## 8. Coverage and integrity

Shown on the page: issues with known status history of all issues, issues excluded for missing history (their time is unknown, never zero), issues without story points,
and the completed issues the ratios rest on, with what was left out and why (not completed, In Progress time outside the period, typed override). Duplicate issue keys
count once. Zero capacity, zero points, no period, no completed issues and an invalid custom window give "n/a" (no division errors). Summed duration can exceed the working
hours because issues overlap. Warnings (planned demand over 100%, observed above capacity, incomplete history, period caveats) are worded as planning and duration signals, not overtime or performance.

## 9. Worked example: person 702 (local production snapshot, `today` = 2026-11-19, year 2026)

Source fields are from `GET /api/performance/workload-analysis?year=2026&person=702` (`profile`, `today`, `holidays`, `leave`, `template`,
`projectEntries`, `project[].issues[]` with `done`, `createdDate`, `resolvedDate`, `inProgressSpans`) fed through `workSummary` / `workHoursRows` / `capacityEffort`.

**Period and capacity.** `profile.firstJoin` = 2025-12-01, `resignDate` = "" → from = 2026-01-01 (the year starts later than First Join), to = 2026-11-19.
Weekdays = **231**; red-day holidays that fell = **12**; leave dates = **15** (sick 7, annual 7, other 1). realWorkingDays = 231 − 12 − 15 = **204**.
Capacity = 204 × (8 − 3) = **1,020 h**. (Form: Meetings taken 204 × 3 = 612 h; Expected available 232 × 5 = 1,160 h.)

**Planned effort (unchanged).** `template.hoursPerStoryPoint` = 1 (the 8 h era ends at 2025); `projectEntries` = {}. 514 issues in 44 epic rows, 942 story points →
**942 h** = the form's "Available for project works" Taken. Breakdown: completed within the period **927 h** (497 issues, done and created in 2026) + not completed **15 h**
(7 issues: OPK-2196, 2203, 2195, 2204, 2205, 2128 To Do; OPUS-1933 Backlog) + typed override 0 = 942 h.

**Planned demand and completed planned effort.** Planned demand = 942 ÷ 1,020 = **92.4%** (planning comparison; all planned effort, with the `plannedNotPeriodAligned` warning because 15 h belongs to 7 issues that are not done).
Completed planned effort = 927 ÷ 1,020 = **90.9%** (done issues created in 2026: completed estimated demand, not work performed). No override exists for 702; with a typed epic override its hours would be in the first figure and not in the second.

**Observed, 08:00–17:00, holidays and recorded leave skipped** (known history for 512 of 514 issues; OPK-2128 and OD-3128 excluded for missing history):

| Quantity | Value |
|---|---|
| Summed (512 issues, clipped, leave days left out) | **846.23 h** (849.83 h before leaving leave days out) |
| De-duplicated | **799.90 h** |
| Observed time coverage | 799.90 ÷ 1,020 = **78.4%** (shown: the rules match capacity's). A third, separate figure: it rests on status history, not on estimates |
| Completed set | 496 issues, 926.5 story points (of 502 pointed with known history: 6 not completed, 0 truncated, 0 typed) |
| Observed hours per point | 846.2 ÷ 926.5 ≈ **0.91 h** (estimated 1 h) |
| Estimate variance | (846.2 − 926.5) ÷ 926.5 ≈ **−8.7%** |

**Elapsed mode:** summed 1,715.33 h, de-duplicated 1,525.08 h; **no coverage** (1,525.08 ÷ 1,020 would read 149.5%: the misleading figure this rule prevents). **Holidays counted or cuti bersama
skipped:** coverage suppressed with its reason. **Data-quality fact:** 507 issues are Done and 343 of them have no resolution date, which is why completion uses the status.
**Epic "TMS In-House: Order Allocation & Control Tower"** (76 issues, all done, all with history): planned 135.5 h, summed 117.41 h, de-duplicated 101.24 h, observed hours per point 0.87 h
(76 completed issues), variance −13.4%, 0 missing points, 0 missing history. **Custom 08:00–17:00** gives the same figures as the preset; the popup rows show 14 After-hours badges.

Independent check (a separate script sharing no code with the app, exact interval arithmetic): capacity 1,020; breakdown 927 / 15; planned demand 92.35%, completed planned effort 90.88%; summed 846.19, de-duplicated 799.90, coverage 78.42%;
completed 496 issues, 0.91 h per point, variance −8.7%; epic 117.42 / 101.24, 0.87 h per point, −13.3% (the app rounds per-issue values to 0.01 h, so figures differ by up to about 0.1 percentage point).
Person 11 (holidays, cuti bersama, observed above capacity) also matches (planned demand 72.6%, completed planned effort 69.8%, coverage 120.7%, 2.91 h per point, +191.3%).

## 10. The existing checklist is unchanged

`capacityEffort.test.ts` pins `workSummary` and `workHoursRows` for this scenario (joined 2025-12-01, 15 leave days, 2026-11-19): Available 232 days / 1,160 h Expected and 942 h Taken; Work Hours Total
261 / 231 days, 2,088 / 1,848 h; Meetings 232 / 204 days, 696 / 612 h; Public holiday 13 / 13 days, 104 h; On leave 16 / 15 days, 128 / 120 h; Total man hours per month 174 / 161.6; Total work hours per month 174 / 168.
