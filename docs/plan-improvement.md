# Status and Utilisation on `/performance`

Read of the Team Performance page (`TeamDashboard` + `/api/performance`). No code was changed.

The table cells **35.1% Behind** (Status column) and **Over utilised** (Utilisation column) are two independent judgements of the same person, for the applied date range. They often look contradictory; they are not.

---

## 1. “35.1% Behind” on Status

This is **completion of assigned story points**, not calendar lateness and not utilisation.

| Piece | Meaning |
| --- | --- |
| **35.1%** | `completed_point ÷ total_point`, shown to one decimal (`Math.round(rate × 1000) / 10`). |
| **Behind** | KPI label for `kpi_state = red`. |

Formula (`kpiState` in `src/lib/performance/team.ts`, PRD §6.6):

```
completion_rate = completed_point / assigned_point   (0 if assigned is 0)

if assigned ≤ 0        → Behind (red)
if rate ≥ 0.90         → On track (green)
if rate ≥ 0.70         → Progressing (yellow)
else                   → Behind (red)
```

Thresholds are settings (`performance.kpi_green_min_ratio` default 0.9, `performance.kpi_yellow_min_ratio` default 0.7). The on-page “Metric definitions” text matches this: Behind &lt; 70%, Progressing 70–90%, On track ≥ 90%.

So **35.1% Behind** means: of the points attributed to this person in the period, **35.1% are in a Done status**. That is well under 70%, so they are Behind.

### What counts as assigned / completed

- Issues in the period (PRD §6.12: **created** in range; updated/resolved only if created date is missing).
- Cancelled / rejected / dropped / declined statuses are excluded from throughput.
- Points per issue = `max(delivered SP, estimated SP)`.
- Attribution: assignee; QA/TE also get issues where they are tester.
- Done vs in-progress vs backlog comes from Jira status / category / configured Done IDs (e.g. “Waiting for deployment” is treated as Done).
- People with **zero** in-range activity are omitted entirely.

Status does **not** look at expected capacity. You can be Behind with a small or a large backlog; the % is only “how much of *their* assigned pile is Done”.

Visible as the full “35.1% Behind” badge to **admins** (and only when `performance.show_kpi_status` is on). Managers still see the Status column’s percentage; the Behind/Progressing/On track word is stripped for non-admins.

---

## 2. “Over utilised” on Utilisation

This is **load vs period capacity**, not how much they finished.

Formula (`utilization` in `src/lib/performance/team.ts`, PRD §6.7):

```
ratio = assigned_point / expected_point

if expected ≤ 0        → unknown (em dash)
if ratio < 0.80        → Under utilised
if ratio > 1.10        → Over utilised
else                   → As expected
```

Thresholds: `performance.utilization_under_max_ratio` (0.8), `performance.utilization_over_min_ratio` (1.1).

**Expected points are the same for every person** in a given date range:

```
expected = expected_sp_per_week × (working_days / 5)
```

Default weekly capacity is **50 SP** (`performance.expected_sp_per_week`). Working days skip weekends and, by default, Indonesian holidays. End date empty → today.

**Over utilised** means assigned points are more than **110% of that capacity**. The badge does not show the ratio in the team table; Workload does.

Admin-only column. Non-admins do not see Utilisation at all.

---

## 3. Why both can be true at once

They share **assigned points** and nothing else.

| | Status | Utilisation |
| --- | --- | --- |
| Question | Of assigned work, how much is Done? | Is assigned work too much vs capacity? |
| Inputs | completed ÷ assigned | assigned ÷ expected |
| This person | 35.1% Done → Behind | assigned &gt; 1.1 × expected → Over utilised |

Typical reading: **too much work on the plate, and most of it is still To do / In progress.** A shorter date range (or a lot of newly created issues that are not Done yet) makes Behind more likely. A long semester with 50 SP/week expected and a large assigned pile makes Over utilised more likely.

---

## 4. Do filters change them?

Short answer: **date range changes the numbers. Tribe / squad / search change who is listed, not a remaining person’s numbers. Health chips only hide rows.**

Pipeline in `/api/performance` (`route.ts`):

1. Narrow **people** by visibility, then tribe / squad / search.
2. Load **issues** for the date range (not by tribe/squad).
3. Build each remaining person’s Status and Utilisation.
4. Then apply the health chip (Behind / Progressing / …).
5. Then sort and paginate.

Draft date/tribe/squad/search do nothing until **Apply filters** (or Enter in search). Semester / Month / 30 days apply immediately. Health chips, sort, and page apply immediately.

### Date range (Start, End, Semester / Month / 30 days)

**Yes — both badges are recomputed.**

- Assigned and completed points change because a different set of issues is in scope.
- Expected points change because working-day count changes. A 30-day window has a much smaller capacity than a semester, so Over utilised is easier to hit on a short range *if* assigned work does not shrink as fast. The opposite is also possible: shrinking the range drops newly-created issues out, so both % and load can move either way.

This is the only filter that changes the **formula inputs** for a given person.

### Tribe, squad, search

**No change to a person who stays on the list.**

These only pick which people go into the build. Issue attribution is still “this person’s assignee (or QA tester) work in the date range”, not “issues whose project belongs to that squad”. If you filter to Ada’s squad, Ada’s 35.1% and Over utilised stay the same.

What *does* change: who appears, Overview totals (“Team completion”, member count), health-count chips (Behind / Progressing / On track numbers), and the attention strip. Those are summed over the filtered people, then labelled “All team” — meaning “not just this page / not the health chip”, **not** “ignore tribe/squad”. If a squad filter is on, “All team” is that squad.

### Health chips (All / Needs attention / Behind / Progressing / On track)

**No — they do not recompute Status or Utilisation.**

Applied after rows exist. “Behind” chip = show people with `kpi_state = red`. “Needs attention” = not green. A person still shows **35.1% Behind** and **Over utilised** with the same values; they may simply disappear from the table.

Overview health counts and the attention strip stay on the pre-health-chip set (date + tribe/squad/search), so they do not shrink when you click Behind.

### Sort, pagination, People / Squads / Tribes view

**No per-person change.** Sort/page only reorder. Squads/Tribes re-aggregate completion and utilisation for the group; they do not rewrite a person’s cells.

### Status dropdown on a person’s own page (`/users/{id}/performance`)

**No.** That filter only paginates issue lists in the browser. Team Status / Utilisation are not on that page.

### Role / visibility

Each person is scored the same way. A non-admin may not *see* Behind or Over utilised (admin-only fields), and they see a smaller people set, but filtering the team page as an admin still follows the rules above.

---

## 5. Worked example (this cell)

Assume semester range, default settings (50 SP/week, Behind &lt; 70%, Over &gt; 110%).

- Status 35.1% Behind → `completed / assigned ≈ 0.351`. Example: 70 completed of 199 assigned.
- Over utilised → `assigned / expected > 1.1`. If the semester has ~35 working days, expected ≈ `50 × 35 / 5 = 350`. 199 / 350 ≈ 0.57 would be **Under** utilised, not Over. So this person’s assigned pile is **above 110% of period capacity** — e.g. if expected were ~180 (shorter range), 199 / 180 ≈ 1.11 → Over utilised.

Exact expected depends on the **applied** start/end, holidays, and `expected_sp_per_week`. Hover the period chip and working-days line on Overview; utilisation is assigned vs that capacity.

---

## Source

- `src/components/performance/TeamDashboard.tsx` — badges, filters, “Metric definitions”
- `src/app/api/performance/route.ts` — filter order: build → summary → health filter → sort → page
- `src/lib/performance/team.ts` — `kpiState`, `utilization`, `buildTeamRows`
- `src/lib/performance/dates.ts` — `expectedPoints`, working days
- `src/lib/performance/issues.ts` — date scope, attribution, Done classification
- `src/lib/performance/config.ts` — default thresholds
- `prd.md` §6.6, §6.7, §7
