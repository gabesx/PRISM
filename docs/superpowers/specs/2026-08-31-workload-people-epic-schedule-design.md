# Workload people × epic schedule (Gantt + Done + To do)

Date: 2026-08-31  
Status: Approved (conversation)  
Surface: `/performance/workload`

## Goal

On Workload, under the existing **WIP story points · squad × Jira project** grid, show **who is on which epic** in the applied date range:

1. **In progress** — person → epic → task, with a week Gantt
2. **Done** — same tree, list only
3. **To do** — same tree, list only, no bars

The squad × project matrix, charts, and people table stay as they are. The three cards reuse the **applied** squad, project, and date filters (including a matrix cell lock). Unapplied draft filters do not change the cards.

## Decisions

| Topic | Choice |
| --- | --- |
| Placement | Three stacked cards on Workload, directly under the WIP matrix. Not a new route. Not a replacement for the matrix. |
| Default expand | People **collapsed**. Epics collapsed until opened. Opening a person shows epics; opening an epic shows that person’s tasks. |
| In-progress bars | Actual start **and** Actual end when both present (`inferred: false`). Otherwise created → today (page `end_date` if set, else today) (`inferred: true`, lighter fill). |
| Done bars | **None in v1.** List: issue key, summary, resolved date. |
| To do bars | **None.** List: issue key, summary, status. |
| Issue set | Same Workload throughput: non-excluded issues already in the page date scope, assigned, visible, lock-applied. |
| In progress card | `classifyStatus` === `in_progress` **and** span overlaps `[start_date, end_date]`. |
| Done card | `classifyStatus` === `done` **and** span overlaps `[start_date, end_date]`. |
| To do card | `classifyStatus` === `backlog`. No span / overlap rule. |
| Epic grouping | Parent with `parentType` equal to `Epic` (trim, case-insensitive). Else **No epic**. One level only (no story → sub-task nesting). |
| Unassigned | Skip. No “Unassigned” person row. |
| Empty person | Omit from a card if they have no issues on that card. |
| Empty card | One line, e.g. “No in-progress work in this lock.” |
| Sprint header (4B, 5A, …) | Out of scope. Week start / week end only. |
| Actual dates in database mode | Star-schema path currently stores Actual start/end as null. Bars are inferred until a later sync fix. Out of scope here. |
| Editing / drag Gantt | Out of scope. |

## Week grid (In progress only)

Enumerate calendar weeks that overlap `[period.start_date, period.end_date]` (the API’s resolved end, today when the user left end blank).

- Week **start** = Monday of that week (same Monday rule as Trends: ISO week, Monday-first).
- Week **end** in the header = **Friday** of that week (matches the spreadsheet). Weekend is not a column.
- Draw bars only on the intersection of the issue span and `[start_date, end_date]`. A bar may start mid-week.
- Person and epic rows: bar = union of visible child spans (same clip). Collapsed person: still one union bar for that person’s in-progress tasks so load is visible without expanding.

Inferred bars: lighter fill than actual-date bars, plus a `title` such as “Inferred from created date”.

## Lock, visibility, filters

Unchanged Workload rules:

- Visibility slice applied before the tree (same people the page already shows).
- Squad lock: roster squad. Project lock: issue project key. **AND**.
- Applied query only (`Apply filters` / URL), not draft dropdowns.

A person appears on a card only if they have at least one issue that passes that card’s rules **and** the lock.

When `meta.empty_reason` is set (page already empty), still return `schedule` with three empty buckets. The UI **hides** the three cards so they do not repeat the page-level empty state. When the page has people but a card has no rows, show that card’s one-line empty copy.

If `schedule` is missing (stale cache mid-deploy), **hide** the three cards. Do not crash.

## API

Extend `GET /api/performance/workload`. Same auth (`access_performance` + engineering section). One fetch.

Bump the workload cache namespace (`performance:workload_v6:…` → next `_vN`) because the cached payload must grow.

Today the cache stores `matrixIssues` without parent/dates/keys. Add a lean `scheduleIssues` array **inside the cache** (all assignees, not visibility-filtered). After cache read, filter by `visibleIdSet` and lock, then `buildScheduleTrees`.

Lean issue fields (minimum):

- `assigneeId`, `issueKey`, `summary`, `statusName`, `projectKey`
- `parentKey`, `parentSummary`, `parentType`
- `actualStart`, `actualEnd`, `createdDate`, `resolutionDate`, `updatedDate`
- `workflow` from `classifyStatus`, `points` from `effectiveSP`

Response addition:

```ts
schedule: {
  weeks: { start: string; end: string }[]; // Monday / Friday Y-M-D
  jira_browse_base: string | null;        // site URL, no trailing /browse
  in_progress: SchedulePerson[];
  done: SchedulePerson[];
  todo: SchedulePerson[];
}
```

`SchedulePerson`: `{ userId, name, epics: ScheduleEpic[] }`  
`ScheduleEpic`: `{ key: string; label: string; tasks: ScheduleTask[] }`  
`No epic` uses `key: "__no_epic__"` and `label: "No epic"` (sorts last under a person).  
`ScheduleTask`: `{ issueKey, summary, status, points, start: string | null, end: string | null, inferred: boolean }`

For **todo**, `start`/`end` are always `null` and `inferred` is `false`.  
For **done**, `start`/`end` may be filled for a later UI; **v1 list does not draw them**. Resolved date shown in the list is `resolutionDate` (fallback `updatedDate`).

Sort: people by name; epics by label (`No epic` last); tasks by `start` then issue key (todo: by issue key).

**Jira links:** when `jira_browse_base` is set, issue keys are `{base}/browse/{issueKey}` (same pattern as Team Performance). When null, keys are plain text.

**Payload:** v1 sends the full trees (same issue universe as Workload). No extra cap. Revisit only if the route is too slow.

**Star-schema Actual dates:** do not block this feature on persisting Actual start/end onto `jira_issues`. Document inferred-heavy Gantt in database mode.

## Span helpers (pure)

Module next to `src/lib/performance/workload.ts` (e.g. `workloadSchedule.ts`). Route stays orchestration.

1. If `actualStart` and `actualEnd` both parse as dates → `{ start, end, inferred: false }` (if end < start, treat as inferred fallback below).
2. Else if workflow is `done` → start = `createdDate`; end = `resolutionDate` ?? `updatedDate`; `inferred: true`. Missing either → drop from Done (no list row without a span that can overlap).
3. Else if workflow is `in_progress` → start = `createdDate`; end = range end; `inferred: true`. Missing created → drop from In progress.
4. Else (`backlog`) → no span; include on To do if assigned and locked.

Overlap: `start <= rangeEnd && end >= rangeStart` (inclusive Y-M-D).

Clip for drawing: `max(start, rangeStart)` … `min(end, rangeEnd)`.

## UI

Client-only pieces used from `WorkloadView`, same card chrome as the matrix.

- **In progress:** sticky left tree; horizontal scroll for weeks; chevrons toggle one node; loading opacity matches the page; inferred vs actual fill as above.
- **Done** and **To do:** same tree chrome, no week grid.

Error: existing Workload error banner covers API failure. No separate schedule error channel.

## Tests

Vitest around the helpers (write failing tests first):

- Span: both actual dates → not inferred; missing → inferred; end before start → inferred path; backlog → no span
- Overlap / clip against a range
- Tree: Epic vs No epic; skip null assignee; lock AND; person omitted when empty on that card
- Split: in_progress / done / backlog land in the right bucket

Route test: successful JSON includes `schedule` with `weeks` and three arrays.

No new verify-performance feature file required; Workload still proves the page loads. Optional later: HTML contains the three card headings.

## Out of scope

- Replacing or restyling the squad × project matrix
- Sprint-name header row
- Persisting Actual start/end on the star schema
- Changelog-based “true” in-progress start
- Drag, edit, CSV export of the Gantt
- Nested epic → story → sub-task beyond one parent level
- A status filter that merges the three cards into one tree
