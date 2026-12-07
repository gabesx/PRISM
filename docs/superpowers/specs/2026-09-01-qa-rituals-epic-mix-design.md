# QA rituals — epic work mix (ritual + development)

Date: 2026-09-01  
Status: Approved (conversation)  
Surface: `/qa/rituals` (same URL)  
API: `GET /api/qa/rituals` (same route)

Extends [QA rituals](./2026-09-01-qa-rituals-design.md). That spec’s ritual rings, title needles, quality types, nav, and date/project filters stay. This spec adds a **work mix** so managers see non-ritual tickets on the same epics, and so Testing is visible when In Progress hours are missing.

## Goal

On Rituals, a manager looking at a project (e.g. FIN from 2026-07-01) can answer:

1. Is QA following prep → scenario → testing → review, and where is time?
2. How much of the same epic is **development** (people who are not QA/TE) vs leftover TE work vs defects?

## Decisions

| Topic | Choice |
|---|---|
| Placement | Same page. Four ritual rings stay. Mix bar at **project overall** and **each epic**. |
| Who | Unchanged: admin, manager, supervisor. Same URL. |
| Development | Assignee is **not** QA/TE via existing `isQaUser(division, role, cfg)`. Roster `divisionOf` first; `jira_users.role` fallback. Not `[BE]`/`[FE]`/Story titles. |
| Ops / admin | **Not** a separate slice. Non-QA/TE assignees are one **Development** bucket. |
| Mix metric | **Ticket count** is primary. Story-point sum is optional on a slice when any ticket has SP (`max(storyPoint, estimatedStoryPoint)` same as throughput). Missing SP does not hide the ticket. |
| Rings | Still In Progress hours (changelog overlay). Every ring also shows **ticket count**, including when hours are `—`. |
| Empty ring | `No tickets` only if count is 0. Testing with tickets but no IP time: 0% / `—` hours + `Show N tickets`. |
| Epic membership | Show an epic if it has ≥1 in-range ticket in **any** mix bucket (ritual, quality, unmatched TE, development, other). |
| Done epics filter | Still: ritual + quality tickets exist and all of them are done. Mix-only development does not make an epic “done” and does not hide a mix-only epic when the filter is off. |
| Issue type Epic | Do not list as a child ticket. Still use parent Epic for grouping. |
| New routes / settings | None in v1. Reuse `performance.qa_division_names` and `performance.test_engineer_roles`. |

## Classification

Pure helpers in `src/lib/performance/qaRituals.ts`. Run after existing range overlap, exclude-status, visibility, and squad/project lock.

First match wins. One bucket per ticket.

1. **Skip as child** if issue type is `Epic` (trim, case-insensitive).
2. **Defect / bug** if `qualityKind` matches existing type-name lists. Listed under `quality` as today. Mix id: `defect` (bugs and defects share the defects slice; keep separate quality lists when the epic is open).
3. **QA ritual** if `ritualDetailForIssue` matches (title needles, then type `Test Execution` → `exec_other`). Listed under `ritual`. Mix id: `ritual`.
4. **Unmatched TE** if leftover, has `assigneeId`, and `isQaUser(division, role, cfg)` is true. Mix id: `unmatched_te`.
5. **Development** if leftover, has `assigneeId`, and `isQaUser` is false (BE, PM, Infra, Apps, EM, Head of Engineer, empty role). Mix id: `development`.
6. **Other** if leftover and `assigneeId` is null. Mix id: `other`.

`division` is `roster.divisionOf.get(assigneeId)` (may be missing). `role` is `jiraUsers` role for that id. Same `isQaUser` as Team Performance.

Quality still wins over ritual titles. Ritual still wins over unmatched TE (a TE-assigned `Test Execution` ticket is ritual Testing, not unmatched TE).

## Mix cells

Five slices, fixed order:

`ritual` → `unmatched_te` → `defect` → `development` → `other`

Labels:

| id | Label |
|---|---|
| ritual | QA ritual |
| unmatched_te | Unmatched TE |
| defect | Defects & bugs |
| development | Development |
| other | Other |

Each cell: `{ id, ticket_count, story_point_sum: number | null }`. `story_point_sum` is null when every ticket in the slice has no effective SP; otherwise the sum of effective SP on tickets that have it (do not treat missing as 0 in the “has SP” sense — omit from sum, count still includes the ticket).

## API

`GET /api/qa/rituals` unchanged URL and auth.

`loadActorContext` already returns `cfg`, `jiraUsers`, `roster`. Pass `divisionOf: roster.divisionOf` and a `roleByUserId` map (from `jiraUsers`) into `buildQaRituals`.

`RitualEpic` additions:

- `mix: MixCell[]` (five cells, always present, count may be 0)
- `other: MixTicket[]` — unmatched TE, development, and other rows

`MixTicket` is the same shape as `RitualTicket` minus `detail`, plus `mix: "unmatched_te" | "development" | "other"`.

`ritual` and `quality` arrays unchanged.

Project overall mix: client roll-up of epics currently in the project tab (same as `rollUpRitualStages`). Do not add a separate payload.

In-progress overlay: existing `/api/qa/rituals/in-progress`. When mix tickets are visible, include their keys in the same batched fetch already used for visible ritual/quality keys.

Response `projects` stays `issueProjectKeys(issues)` (all projects in the loaded set, not only ritual epics).

## UI

`QaRitualsView`:

- Overall block: existing four rings, then a mix bar (Usage-style segments or equivalent existing dashboard pattern). Click slice → ticket list for that slice across visible epics. Ritual slice lists ritual tickets; defect lists quality; others list `other` filtered by `mix`.
- Epic card: mix bar under or above the four rings (above rings so count mix is the first leadership scan). Rings keep click-to-list. Mix click lists that epic’s tickets for the slice.
- Ring caption always includes ticket count.
- Empty page copy: only when **no** epics after mix membership (no ritual, quality, or other work). Replace “No ritual tickets or bugs/defects” with “No tickets in this range.”

No new nav item.

## Tests

`src/lib/performance/qaRituals.test.ts`:

- BE-roster assignee, type Task, summary `[BE] …` → development; epic still created.
- TE-roster assignee, type Task, `[TE] Create Test Doc` → unmatched_te, not ritual.
- TE-roster assignee, type `Test Execution` → ritual `exec_other`, mix ritual count 1, unmatched_te 0.
- Bug/defect type → quality + mix defect, not development even if assignee is BE.
- Unassigned Task → other.
- Type Epic → not in ritual/quality/other lists.
- Mix ticket_count sums; SP sum null when all SP missing; SP sum when present.
- `isDoneRitualEpic` ignores development-only tickets (epic with only development is not done).
- `filterRitualEpics(doneOnly=false)` includes development-only epic.

Route test: `buildQaRituals` is still called; if the route test mocks the builder, extend the mock type or assert the new args include division/role maps. Prefer unit tests on the pure builder over a heavy route change.

## Out of scope

- New Settings fields for mix prefixes.
- Separate ops/admin mix slice.
- Changing changelog In Progress calculation.
- Broadening ritual title needles (`[TE] Happy Flow`, `Test data prep`) — leftover TE stays in unmatched TE until a later ritual-match change.
- Supervisor-only vs admin mix (same view).

## Error handling

API failures unchanged (403 / 500). An epic is emitted only if it has at least one child ticket after classification, so a mix of five zeros never appears as its own epic.
