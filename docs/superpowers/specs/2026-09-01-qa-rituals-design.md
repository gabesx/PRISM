# QA rituals — TE/QA stage time and bugs per epic

Date: 2026-09-01  
Status: Approved (conversation)  
Surface: `/qa/rituals`  
API: `GET /api/qa/rituals`

## Goal

Give leadership a place to **see** where TE/QA rituals take time and where quality work piles up, so they can spot waiting vs heavy work and raise throughput.

Data is **inferred from already-synced Jira** (title, issue type, created/resolved, in-progress duration). There is **no capture form** and no comment mining. “Blocked” is read as: long calendar span + short or missing in-progress time.

## Decisions

| Topic | Choice |
|---|---|
| Approach | Synced issues only. No live JQL. No Chat digest in v1. |
| Nav | New top-level **QA** group. One item: **Rituals**. Not mixed into Engineering. |
| Who | Same as Engineering deep links: admin, manager, supervisor. Other roles: group hidden; URL `notFound()`; API 403. |
| Date range | Same control as Workload / Team Performance (semester default, inclusive Jakarta Y-M-D). |
| Filters | Applied `squad` and `project` (same AND lock as Workload). No draft-filter side effects. |
| Issue in range | Created → resolved (or created → range end if open) **overlaps** `[start_date, end_date]`. Cancelled / dropped / declined excluded via existing exclude-status patterns. |
| Ritual match | Case-insensitive **substring** on summary. First configured pattern that matches wins. Unmatched titles are **not** ritual work (no Other column). |
| Bar columns | Four: Prep → Scenario → Testing → Review. Testing rolls up the three execution titles. |
| Opened epic | Testing splits into Positive / Negative / Exploratory (omit empty flavors). |
| Bugs / defects | Existing Settings type names. Never classified as a ritual stage. Chip on the strip; full list when the epic is open. |
| Epic grouping | Same as Workload `epicBucket`: parent type Epic (trim, case-insensitive) else **No epic**. One parent level. |
| Hours on a ticket | Main: calendar span clipped to the range. Beside: in-progress duration when known, else `—`. |
| Hours on a stage cell | Large: **pipeline** (earliest created → latest resolved or range end among tickets in that stage). Small: **sum of in-progress** (omit if all missing). |
| Duration copy | Existing `formatDuration` (PRD §8): `3.2h`, `1.2d`, or `12m`. Null / ≤0 → `—`. Do not invent `Xd Yh`. |
| Sort | Epics by sum of the four stage pipeline seconds, descending. **No epic** last. |
| Capture / comments | Out of scope. |

## Nav and page

`buildNav` adds a `qa` group when `canViewEngineeringSections(role)`:

- Label **QA**
- Item **Rituals** → `/qa/rituals`, hint `TE/QA stage time and bugs per epic`

`resolveActiveGroup`: `pathname.startsWith("/qa")` → `"qa"`. Engineering and Settings matching unchanged.

Page: `src/app/(authenticated)/qa/rituals/page.tsx`, `force-dynamic`, same gate as Workload (`getCurrentUser` + `canViewEngineeringSections` → `notFound()`). Default start date: same semester helper as Workload. Client view fetches the API.

Header: eyebrow **QA**, `h1` **Rituals**. Legend (one line): *Long calendar + short in-progress ≈ waiting; both long ≈ heavy work.*

Empty `epics`: short empty state, not an error.

## Classification

Pure helpers in `src/lib/performance/qaRituals.ts` (name may match this module). Reuse `epicBucket` / `NO_EPIC_KEY` / `NO_EPIC_LABEL` from `workloadSchedule.ts`. Reuse `classifyStatus` exclude patterns. Reuse `performance.bug_issue_type_names` and `performance.defect_issue_type_names` (exact, case-insensitive), same as Team Performance.

### Title patterns (Settings)

Six **text** keys so General settings does not need a new field type. Defaults:

| Key | Bar column | Detail group | Default substring |
|---|---|---|---|
| `performance.qa_ritual.match.prep` | `prep` | Test data preparation | `Test data preparation` |
| `performance.qa_ritual.match.scenario` | `scenario` | Test scenario creation | `Test Scenario creation` |
| `performance.qa_ritual.match.exec_positive` | `testing` | Positive | `[Test Execution][Positive Scenario]` |
| `performance.qa_ritual.match.exec_negative` | `testing` | Negative | `[Test Execution][Negative Scenario]` |
| `performance.qa_ritual.match.exec_exploratory` | `testing` | Exploratory | `[Test Execution][Exploratory Scenario]` |
| `performance.qa_ritual.match.review` | `review` | Review · test doc QA | `[Review] Result Test Doc QA` |

Match order: **prep, scenario, exec_positive, exec_negative, exec_exploratory, review**. Empty setting string = that pattern is off.

Settings UI: new group **QA rituals** on the Atlassian tab (next to quality issue types). Hint: substring in the Jira summary; first match wins.

An issue is **ritual** if a pattern matches. An issue is **bug** or **defect** by type. If a bug title also matches a ritual pattern, it is **only** a bug/defect (type wins). A ritual ticket is never counted in the chip.

### Epic row membership

Show an epic if it has ≥1 in-range ritual ticket **or** ≥1 in-range bug/defect. Stage cell with no tickets: pipeline and in-progress are null (`—`).

## Hours (pure)

All calendar math is Jakarta Y-M-D, inclusive.

**Ticket calendar seconds:**  
Jakarta calendar days only (ignore clock time). `start = localDateStr(createdDate)`. `end = localDateStr(resolutionDate)` if present and parseable, else the API’s resolved range end (today when the user left end blank). If `end < start`, treat as a one-day span on `start`. Clip to `[rangeStart, rangeEnd]`. Seconds = `(clippedEnd − clippedStart + 1) * 86400`. Missing `createdDate`: drop the issue from ritual/quality sets (cannot overlap).

**Ticket in-progress seconds:** existing resolver used by person/detail pages (`in_progress_duration_seconds` / changelog when that setting is on). Only positive values. Otherwise null.

**Stage pipeline seconds:** min(clipped ticket starts) → max(clipped ticket ends) among ritual tickets in that **bar** column. One wall-clock interval, not a sum. Empty stage: null.

**Stage in-progress sum:** sum of non-null ticket in-progress seconds in that bar column. If none: null (hide the small figure).

**Epic sort key:** sum of non-null stage pipeline seconds. Ties: epic label ascending. `NO_EPIC_KEY` always last.

**Chip:** `bug_count` and `defect_count` are counts of in-range issues of those types (including done).

## API

`GET /api/qa/rituals`

Query: `start_date`, `end_date`, `squad`, `project`, `refresh` — same parsing as Workload (`parseYmdRange`, lock `all`/empty = no lock).

Auth: session + `access_performance` + `canViewEngineeringSections`. Else 403 `{ success: false, message: "Forbidden." }`. Bad dates: same 400 as other performance routes.

Load path: same cached issue universe and visibility slice as Workload (supervisor/manager scope). Do **not** require an assignee (Rumus Workload schedule skips unassigned; this page keeps unassigned ritual/quality tickets — they still belong to an epic).

Cache: own namespace, e.g. `performance:qa_rituals_v1:…`, same TTL pattern as Workload. `refresh=true` bypasses.

```ts
type RitualBarId = "prep" | "scenario" | "testing" | "review";
type RitualDetailId =
  | "prep"
  | "scenario"
  | "exec_positive"
  | "exec_negative"
  | "exec_exploratory"
  | "review";

type RitualTicket = {
  issueKey: string;
  summary: string;
  status: string;
  assigneeName: string | null;
  detail: RitualDetailId;
  calendar_seconds: number;
  calendar_label: string;           // formatDuration
  in_progress_seconds: number | null;
  in_progress_label: string | null;
};

type QualityTicket = Omit<RitualTicket, "detail"> & { kind: "bug" | "defect" };

type StageCell = {
  bar: RitualBarId;
  pipeline_seconds: number | null;
  pipeline_label: string | null;
  in_progress_sum_seconds: number | null;
  in_progress_sum_label: string | null;
};

type RitualEpic = {
  key: string;
  label: string;
  stages: StageCell[];              // always four, bar order
  bug_count: number;
  defect_count: number;
  ritual: RitualTicket[];           // detail order: prep, scenario, +/–/expl, review
  quality: QualityTicket[];         // defects then bugs, then issue key
};

// 200
{
  success: true;
  period: { start_date: string; end_date: string };
  jira_browse_base: string | null;
  epics: RitualEpic[];
}
```

`jira_browse_base`: site URL without trailing `/browse` (same as Workload schedule). Keys link to `{base}/browse/{issueKey}` when set; else plain text.

## UI

Client: `src/components/performance/QaRitualsView.tsx` (plus a small strip component if the file would otherwise do too much).

Collapsed card per epic:

- Title: epic key · label
- Chip: `Bugs · N` and `Defects · N` (always show both, including zero)
- Four equal columns: **Test data preparation**, **Test scenario creation**, **Testing**, **Review · test doc QA**
- Large: `pipeline_label` or `—`
- Small: `in_progress_sum_label` prefixed with context, e.g. `3.2h in progress`, hidden when null
- Cell fill width: that stage’s `pipeline_seconds / max(pipeline_seconds on this epic)`; empty stage no fill

Click row toggles open. Open body:

1. Ritual tickets grouped by detail (Testing’s three flavors under a Testing heading)
2. Each row: key (Jira link), summary, status, assignee or `—`, calendar label, in-progress label or `—`
3. **Defects** then **Bugs** with the same columns

No edit controls. API error: one page banner (Workload pattern). Loading: opacity on the list, not a blank page.

## Tests

Vitest, failing first, on `qaRituals.ts`:

- Title → detail id (case, substring, first match, no match, empty pattern off)
- Type wins over title (Bug titled like a ritual → quality only)
- Testing rollup: three details → one `testing` pipeline
- `epicBucket` reuse: Epic parent vs No epic
- Overlap: outside range dropped; cancelled dropped
- Clip: ticket created before the window does not count pre-range days
- Pipeline ≠ sum of calendars when two tickets overlap
- In-progress sum ignores nulls; all null → null
- Sort: slower pipeline first; No epic last
- Chip counts include done bugs/defects

Route: 403 for a user who cannot see Engineering sections; 200 `success` + `epics` array for admin.

Nav: `qa` group present for admin/manager/supervisor; absent for roles that fail `canViewEngineeringSections`; Engineering items unchanged.

No new verify-performance feature file required for v1. Optional later: HTML contains `h1` Rituals and eyebrow QA.

## Out of scope

- Manual blocker notes, comments, labels-as-blockers
- Live JQL / extra Jira fields
- Google Chat digest
- Person-level Gantt or story → sub-task nesting
- Merging this into Workload or Team Performance
- A fifth bar column for bugs
- New duration format besides `formatDuration`
