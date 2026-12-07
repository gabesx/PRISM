# Workforce Analysis

Team-level planning: can the available workforce cover the demand we have on record, by team, role and period? It is a decision-support
page, not a performance tool. It never scores, ranks or labels a person, and it never presents an estimate as a fact.

Page: **Planning → Workforce Analysis** (`/performance/workforce-analysis`). Views: Overview, Teams, Roles and skills, People, Scenarios.

## It is separate from Workload Analysis

Workforce Analysis reads **none** of the Workload Analysis tables, rows, project hours or calculations
(`workload_analysis_*`, `lib/performance/workloadAnalysis*`). It is built on the **capacity engine** (`lib/capacity/calc.ts`), which works only from
explicit, effective-dated records and never from Jira activity. Reuse is limited to the capacity engine, its access rules and its loader.

| Layer | File | Notes |
|---|---|---|
| Domain (pure, no DB, no clock) | `src/lib/workforce/analysis.ts` | gap, confidence, team rows, totals, period buckets, role coverage, scenarios, scenario validation |
| Display rules (pure) | `src/lib/workforce/format.ts` | gap wording, "Unknown" wording, sorting, CSV |
| Request parsing (pure) | `src/lib/workforce/params.ts` | every filter validated and bounded |
| Server read path | `src/lib/workforce/load.ts` | authorization and suppression live here, at the query |
| API | `app/api/performance/workforce-analysis/route.ts`, `…/scenario/route.ts` | reuse `lib/capacity/gate.ts` |
| UI | `src/components/performance/workforce/*` | no business logic |

One additive change to the shared engine: `PersonCapacity` gained `grossHours` and `unavailableHours` (and the day resolver `scheduledHours`). No
existing figure changes; all 83 capacity tests still pass.

## Sources for each metric

| Metric | Source | Window |
|---|---|---|
| People, active status | `jira_users` (active, not deleted), within the viewer's visibility scope | now |
| Team membership and share | `capacity_memberships` (effective-dated). A person with no record falls back to their roster squad, labelled "implied" | the selected period |
| Working schedule | `capacity_schedules` (hours per day, work days, holiday region) | the selected period |
| Holidays | `capacity_holidays` by region (and the Indonesian list in Settings for region `ID`, when that setting is on) | the selected period |
| Leave | `person_leave_days` (merged accounts folded into one person) | the selected period |
| Committed demand | `capacity_adjustments` of kind `planned`, for the team (or unassigned), prorated by calendar days when a record only partly overlaps | the selected period |
| Role and level | `jira_users.role` / `.level`: the **declared** roster value | now |
| Last refreshed | calculation time, plus the newest `updated_at` of the schedule, membership and planned-hours records | |

## Formulas

```
gross capacity        = scheduled hours on working days (x the person's share of the team)
unavailable time      = holidays + approved leave on scheduled working days (each date once) (x share)
net available         = gross - unavailable
non-delivery hours    = interviews, training, ... recorded explicitly as non-delivery (shown, never hidden)
delivery capacity     = net available - non-delivery hours      (an authorised manual override replaces it)
committed demand      = delivery work planned for THIS team in the period (planned-hours records)
unallocated capacity  = delivery capacity - committed demand    (the same number as the gap)
capacity gap          = delivery capacity - committed demand    > 0 headroom, < 0 shortfall, only when comparable
```

**Decision applied:** non-delivery time stays visible (its own column, card line and CSV column) but is kept out of the comparison: the gap compares
delivery capacity with committed delivery demand. Only non-delivery time that was explicitly recorded is subtracted; nothing is estimated.

Comparable means: capacity is **complete** (every member has a schedule covering every day they belong to the team), the team has at least one
member, the row is not suppressed, and a committed figure is recorded for the team. Otherwise the gap is **Not comparable** with the reason.

Other rules:

- A date that is both a holiday and a leave day is one date, one state: subtracted once. Leave on a non-working day removes nothing.
- A person split over several teams is never counted for more than one person-day: shares over 100% are scaled down proportionally, and the person
  counts once in the overall headcount.
- A member with no schedule on a day is **unknown**, never a full-time default. A team with an unknown member shows capacity as a lower bound
  (`≥ N h`); a team where nobody has any schedule shows it as **Unknown**.
- "0 planned hours" is not "zero demand": no record means **Not recorded**.
- **Planned hours count only for the team they name.** A planned record with no team is not demand for any team (the shared capacity engine would count
  it toward every team the person belongs to, double counting someone split across teams). Such records are reported as a data finding.
- Period buckets are ISO weeks (Mon–Sun) or calendar months, clipped to the selected period; no day is in two buckets or none. `auto` is weekly up to
  10 weeks, monthly beyond. Periods are at most 400 days.
- All dates are plain calendar dates (no time zone shift); a person's schedule decides which days count.

### Recording committed demand (process)

Team leads record planned hours **monthly**, and update them when scope or staffing changes materially (Capacity page → planning records, kind
`planned`, with the team named). A team with no record shows **Not recorded**, never zero. A plan whose supporting records were last changed more than
35 days ago is flagged (`stale_plan`) and the team's confidence drops from High to Medium; the gap is still shown.

### Confidence

Rates the **inputs**, never a person or the future: **High**: complete schedules, a recorded plan, no data findings. **Medium**: complete capacity but
demand missing, or a finding applies (implied roster membership, a region with no holiday list, overlapping schedules, a manual override, merged
accounts, schedules not updated for 90+ days, a plan not updated for 35+ days, planned hours that name no team). **Low**: incomplete capacity. **None**: no members or suppressed. A scenario row is never more certain
than its baseline.

### Scenarios (hypothetical)

Who may run one: **managers** (and admins) by default, and **authorised planning leads** through the per-user grant `workforce_scenario` (the existing
`extraPermissions` mechanism). This is a dedicated capability, `workforce.scenario`, so supervisors, who may run the Forecast page, do **not** get it by
default and the Forecast permissions are untouched. Moving a **named** person additionally needs `capacity.view_individual`.

Add or remove headcount, move a share of a named person between teams, adjust committed demand, model leave. Changes move net and delivery capacity by
the same amount (recorded non-delivery hours are assumed unchanged) and the gap is re-derived from delivery capacity. A scenario is a **read**: the server
recalculates in memory (`POST …/scenario`) and returns baseline and hypothetical rows side by side. Nothing is written: no table, no setting, no
audit row (a database test counts rows before and after). Every scenario figure is labelled hypothetical, exports are marked, and Reset or leaving the
page discards it. Assumptions are printed per change (for example: added headcount uses a plain 5-day week and ignores holidays, leave and ramp-up).
A change that cannot be applied honestly (unknown capacity, no committed figure to adjust, a person not visible) is skipped with a note.

## Access and privacy

- Page and API need `capacity.view_squad` (admin, manager, supervisor) and the existing **capacity** planning switch. Scenarios additionally need
  `workforce.scenario` (managers by default; planning leads by grant). Moving a **named** person needs `capacity.view_individual`.
- Only people in the viewer's existing visibility scope are loaded; a team or person outside it does not exist for them.
- Without `capacity.view_individual`: no names, no People view, and any team, role or team×role group under **3 people** (the floor, kept at 3 and shared
  with KPI Alerts, asserted in tests) is suppressed (no figures,
  no single-person flag). Applying a role filter that leaves under 3 people suppresses the group too, and so does a filter that removes 1 or 2 of a team's people (complementary suppression: otherwise unfiltered minus filtered would reveal them). The floor is a **per-row** protection: it is not a guarantee against comparing rows. See *Privacy policy* below.
- People view: alphabetical by default, optional sort by role or team only. No scores, ranks, labels or performance language.
- No new tables, columns or permissions. The page is a Settings feature toggle ("Workforce Analysis") and a Roles & Access page like any other.

### Privacy policy: floor of 3 per row; comparison over time is accepted (residual risk)

The floor of 3 and the role-filter complement rule protect each reported row. They do **not** stop a viewer without `capacity.view_individual` from
comparing rows over **time**, because team membership is effective-dated and the period is free (1 to 400 days; weekly or monthly rows are also returned
in the same response).

- **What can be inferred:** when one person joins, leaves or changes allocation inside the range, two reportable rows (for example week 1: 3 people, 120 h;
  week 2: 4 people, 160 h) differ by that person, so their scheduled hours (`grossHours`, and net/delivery) can be derived. Verified against stored
  records (checked with a throwaway database probe, not kept as a test, so as not to freeze the behavior): 3 members on 2026-03-02 = 24 gross h for the day, 4 members on
  2026-03-09 = 32 gross h.
- **Leave:** `unavailableHours` (holidays plus leave) is shown per row, so a one-day range shows that *someone* in the team was on leave (for example
  8 h of 4 people). That is a group statement. It becomes a statement about one person only when the viewer already knows the others' absences, or by
  the same joiner/leaver difference above. Workforce Analysis never shows who.
- **Not affected:** a team whose members and schedules are stable across the compared ranges. Comparing ranges then only slices the same group more finely.
- **Where it comes from, and what is shared:** `computeSquadCapacity` over `gather` (`lib/capacity/load.ts`). The per-row floor and the free period are shared with the
  Capacity page, whose squad totals (`availableHours`, `deliveryHours`, `nonDeliveryHours`, `plannedHours`, `availableDays`) can be compared across periods in the same
  way, so the joiner/leaver inference on **scheduled and net hours** exists there too. The explicit **gross and unavailable (holiday plus leave) hours** are shown by
  Workforce Analysis and not as totals on the Capacity page; there, leave is only implicit (`availableDays` against the calendar). The explicit leave figure is therefore
  a Workforce Analysis addition to the shared exposure.
- **Policy chosen (Option A):** keep the floor of 3 per reported row and **explicitly accept** that comparing rows over time can reveal the scheduled hours of a
  person who joins, leaves or changes allocation. No suppression based on membership change and no stronger threshold for unavailable time is applied.
- **Why:** what can be inferred is a person's scheduled hours, which is low-sensitivity. Leave stays a group statement unless the viewer already knows the others'
  absences. The affected viewers (`capacity.view_squad` without `capacity.view_individual`) are already inside a visibility scope, and individual access can be
  granted to them anyway. Suppressing rows when membership changes would hide the teams most in need of planning and would still not stop two separate stable
  periods from being subtracted; a stronger threshold only moves the problem from 3-and-4 people to 5-and-6.
- **Revisit when:** the privacy or data-protection owner classifies leave or scheduled hours as sensitive, or decides the floor must hold across periods. The
  likely response is a stronger rule on unavailable time (a larger group size and/or a minimum range) applied to **both** Workforce Analysis and the Capacity page
  through one shared floor function (`lib/capacity/load.ts`, `allSquads.ts`, KPI Alerts, Workforce Analysis), not a patch on this page alone.
- **Who decides:** the privacy or data-protection owner decides the classification; product records the decision and owns the page; workforce leadership is consulted
  as the users of the data.
- **How it is stated to users:** the floor is a per-row protection. It is not described anywhere as preventing comparison across periods.

## Known data gaps (shown in the UI as Unavailable, never fabricated)

| Missing | What the page does |
|---|---|
| **Skills / competencies**: no source exists anywhere in the application | Skills panel and filter are shown as Unavailable with the reason. No skill is inferred from Jira. Coverage is by **declared role** only. See the proposal below |
| **Required** roles or skills per team: no source | Role coverage shows who holds each role, not a gap against a requirement |
| **Forecast demand in hours**: the Forecast page works in story points | Not added to capacity; labelled unavailable |
| **Historical effort**: no logged-effort source integrated | Not shown. Jira estimates and status durations are not effort and are not used |
| **Employment status** beyond active/inactive | Only active people are loaded; the filter is disabled and says so |
| **Planned hours with no team** | Not counted for any team; reported as a finding |

## Proposed skills source (not built in this PR)

Skills stay **unavailable** until a verified skills table exists. Proposal, for a separate change:

```
skills            (id, key unique, name, category, active)                   -- the controlled vocabulary; no free text
person_skills     (id, jira_user_id -> jira_users, skill_id -> skills,
                   level smallint null,                                      -- only if a single scale is agreed (e.g. 1-4); otherwise null
                   status  'self_reported' | 'verified' | 'expired',
                   source  varchar(40), valid_from date, valid_to date null, -- effective-dated like the other capacity records
                   verified_by_user_id null, verified_at timestamptz null,
                   version int, created/updated_*)                           -- optimistic concurrency, same as capacity records
```

Verification flow: a person or their lead proposes a skill (`self_reported`); a **different** authorised person (the lead, never the person
themselves) verifies it (`verified`, with who and when, written to the audit log with the other planning writes); a record not re-verified within an agreed
period becomes `expired` and is shown as stale, not dropped. Proficiency is shown only if one consistent scale is adopted; verified, self-reported and
expired skills are always shown separately. Workforce Analysis would then add: coverage per required skill, people per skill, single-person
dependencies, and missing/stale/unverified records, all with the same suppression floor (3). A **required skills per team** table is also needed
before any skill *gap* can be stated; without it, only concentration can.

## Decisions

Applied in this PR:

1. **Skills**: a verified skills table is the future source of truth; skills stay unavailable now (no table exists). Proposal above.
2. **Committed demand**: recorded monthly by team leads, updated on material scope or staffing change; missing stays "Not recorded"; stale and unassigned
   plans are flagged.
3. **Non-delivery hours**: visible, separate; the gap is delivery capacity minus committed delivery demand.
4. **Privacy floor**: 3 people per reported row, unchanged. Comparing rows over time is an accepted, documented residual risk (see *Privacy policy*).
5. **Scenarios**: managers and authorised planning leads (dedicated `workforce.scenario` capability); in memory only, never saved.

Things the current implementation cannot safely support (flagged, not guessed):

- **Enforcing the monthly cadence or who "team leads" are.** The application has no notion of a team lead. Recording planned hours needs `capacity.edit`
  (managers and admins by default, scoped to people the user can see); a supervisor-level lead needs the per-user `capacity_edit` grant. The staleness
  check is an **approximation**: it uses the newest change to any planning adjustment loaded for the team's people (planned, non-delivery or override),
  not planned hours alone, so it can miss a stale plan but never invents one. There are no reminders.
- **Distinguishing delivery demand from other planned work.** `planned` records have no delivery/non-delivery type; non-delivery time is its own
  record kind. If leads put non-delivery work into `planned`, it will count as demand. This needs a recording convention.
- **Skills of any kind** (no table, no verification flow, no owner).
- **"Authorised planning leads" as a role.** They are represented as a per-user grant (`workforce_scenario`). A named role for them would need a decision
  in Roles & Access.

## Validation

`npx vitest run` (unit, route authorization, UI states) and `npm run test:db` (`src/lib/workforce/workforce.db.test.ts` against a real PostgreSQL).
Also checked live in a browser (five views, scenario round trip, phone width without horizontal overflow, no console errors).
