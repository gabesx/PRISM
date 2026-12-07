# Workload People × Epic Schedule Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** On `/performance/workload`, under the existing WIP squad × project grid, show three cards — In progress (person → epic → task Gantt), Done (list), To do (list) — from the same filters as the rest of the page.

**Architecture:** Pure helpers in `workloadSchedule.ts` compute spans, week headers, and person/epic trees. `GET /api/performance/workload` caches lean `scheduleIssues` (cache key `_v7`), then filters by visibility + AND lock and attaches `schedule` on the JSON. `WorkloadView` renders three cards via `WorkloadScheduleCards.tsx` (Gantt only on In progress).

**Tech Stack:** Next.js App Router, existing Workload fetch, Vitest, React client components. No chart library.

**Spec:** `docs/superpowers/specs/2026-08-31-workload-people-epic-schedule-design.md`

## Global Constraints

- Do not replace or restyle the WIP story points · squad × Jira project matrix.
- People and epics default **collapsed**. Collapsed person still shows a union Gantt bar.
- In-progress bars: Actual start **and** Actual end → `inferred: false`; else created → range end, `inferred: true`, lighter fill.
- Done v1: list only (key, summary, resolved date). No week grid.
- To do: list only, no bars. `start`/`end` always null.
- Epic = `parentType` trim, case-insensitive `Epic`. Else key `__no_epic__`, label `No epic` (sorts last).
- Skip null `assigneeId`. Omit a person from a card with zero tasks there.
- Same applied squad/project/date lock as Workload (AND). Draft filters unused.
- Hide all three cards when `meta.empty_reason` is set, or when `schedule` is missing.
- Cache key `performance:workload_v6:` → `performance:workload_v7:`.
- `workloadSchedule.ts` must not import `next/headers` or `@/lib/db`.
- No sprint-name header, no drag/edit, no star-schema Actual date persistence.
- Commit only if the user explicitly asked for git commits; otherwise skip every Commit step.

## File map

| File | Role |
| --- | --- |
| `src/lib/performance/workloadSchedule.ts` | Spans, weeks, clip, bar %, trees |
| `src/lib/performance/workloadSchedule.test.ts` | Unit tests for the module |
| `src/app/api/performance/workload/route.ts` | Cache lean issues, attach `schedule` |
| `src/app/api/performance/workload/route.test.ts` | `schedule` on JSON |
| `src/components/performance/WorkloadScheduleCards.tsx` | Three cards + Gantt |
| `src/components/performance/WorkloadView.tsx` | Types + mount cards under the matrix |

---

### Task 1: Span, overlap, clip, weeks, bar placement

**Files:**
- Create: `src/lib/performance/workloadSchedule.ts`
- Create: `src/lib/performance/workloadSchedule.test.ts`

**Interfaces:**
- Consumes: Y-M-D strings; workflow `"done" \| "in_progress" \| "backlog"`
- Produces:
  - `ymdPart(raw: string | null): string | null`
  - `issueSpan(input: { workflow; actualStart; actualEnd; createdDate; resolutionDate; updatedDate; rangeEnd: string }): { start: string; end: string; inferred: boolean } | null`
  - `spansOverlap(start: string, end: string, rangeStart: string, rangeEnd: string): boolean`
  - `clipSpan(start: string, end: string, rangeStart: string, rangeEnd: string): { start: string; end: string }`
  - `enumerateScheduleWeeks(rangeStart: string, rangeEnd: string): { start: string; end: string }[]`
  - `barPlacement(clipStart: string, clipEnd: string, weeks: { start: string; end: string }[]): { leftPct: number; widthPct: number } | null`
  - `NO_EPIC_KEY = "__no_epic__"`
  - `NO_EPIC_LABEL = "No epic"`

- [ ] **Step 1: Write the failing tests**

Create `src/lib/performance/workloadSchedule.test.ts`:

```typescript
import { describe, expect, it } from "vitest";
import {
  barPlacement,
  clipSpan,
  enumerateScheduleWeeks,
  issueSpan,
  spansOverlap,
  ymdPart,
} from "./workloadSchedule";

describe("ymdPart", () => {
  it("takes the calendar date from an ISO timestamp", () => {
    expect(ymdPart("2026-02-23T15:00:00.000Z")).toBe("2026-02-23");
  });
  it("returns null for blank", () => {
    expect(ymdPart(null)).toBeNull();
    expect(ymdPart("  ")).toBeNull();
  });
});

describe("issueSpan", () => {
  const rangeEnd = "2026-03-13";
  const base = {
    actualStart: null as string | null,
    actualEnd: null as string | null,
    createdDate: "2026-02-23",
    resolutionDate: null as string | null,
    updatedDate: "2026-02-24",
    rangeEnd,
  };

  it("uses actual start and end when both exist", () => {
    expect(
      issueSpan({
        ...base,
        workflow: "in_progress",
        actualStart: "2026-02-23T00:00:00Z",
        actualEnd: "2026-02-27T00:00:00Z",
      })
    ).toEqual({ start: "2026-02-23", end: "2026-02-27", inferred: false });
  });

  it("falls back when actual end is before actual start", () => {
    expect(
      issueSpan({
        ...base,
        workflow: "in_progress",
        actualStart: "2026-02-27",
        actualEnd: "2026-02-23",
      })
    ).toEqual({ start: "2026-02-23", end: rangeEnd, inferred: true });
  });

  it("infers done from created → resolution", () => {
    expect(
      issueSpan({
        ...base,
        workflow: "done",
        resolutionDate: "2026-02-27",
      })
    ).toEqual({ start: "2026-02-23", end: "2026-02-27", inferred: true });
  });

  it("uses updated when done has no resolution date", () => {
    expect(issueSpan({ ...base, workflow: "done", resolutionDate: null })).toEqual({
      start: "2026-02-23",
      end: "2026-02-24",
      inferred: true,
    });
  });

  it("drops done when created or end is missing", () => {
    expect(
      issueSpan({ ...base, workflow: "done", createdDate: null, resolutionDate: "2026-02-27" })
    ).toBeNull();
  });

  it("infers in progress from created → range end", () => {
    expect(issueSpan({ ...base, workflow: "in_progress" })).toEqual({
      start: "2026-02-23",
      end: rangeEnd,
      inferred: true,
    });
  });

  it("drops in progress without created", () => {
    expect(issueSpan({ ...base, workflow: "in_progress", createdDate: null })).toBeNull();
  });

  it("returns null for backlog", () => {
    expect(issueSpan({ ...base, workflow: "backlog" })).toBeNull();
  });
});

describe("spansOverlap and clipSpan", () => {
  it("overlaps inclusive Y-M-D", () => {
    expect(spansOverlap("2026-02-23", "2026-02-27", "2026-02-01", "2026-02-28")).toBe(true);
    expect(spansOverlap("2026-03-01", "2026-03-05", "2026-02-01", "2026-02-28")).toBe(false);
    expect(spansOverlap("2026-02-28", "2026-03-02", "2026-02-01", "2026-02-28")).toBe(true);
  });

  it("clips to the range", () => {
    expect(clipSpan("2026-02-20", "2026-03-10", "2026-02-23", "2026-02-27")).toEqual({
      start: "2026-02-23",
      end: "2026-02-27",
    });
  });
});

describe("enumerateScheduleWeeks", () => {
  it("emits Monday–Friday weeks overlapping the range", () => {
    expect(enumerateScheduleWeeks("2026-02-23", "2026-03-06")).toEqual([
      { start: "2026-02-23", end: "2026-02-27" },
      { start: "2026-03-02", end: "2026-03-06" },
    ]);
  });

  it("includes the week that contains a mid-week start", () => {
    expect(enumerateScheduleWeeks("2026-02-25", "2026-02-25")).toEqual([
      { start: "2026-02-23", end: "2026-02-27" },
    ]);
  });
});

describe("barPlacement", () => {
  const weeks = [
    { start: "2026-02-23", end: "2026-02-27" },
    { start: "2026-03-02", end: "2026-03-06" },
  ];

  it("places a full first week at 0–50%", () => {
    expect(barPlacement("2026-02-23", "2026-02-27", weeks)).toEqual({ leftPct: 0, widthPct: 50 });
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run src/lib/performance/workloadSchedule.test.ts`

Expected: FAIL (module or exports missing).

- [ ] **Step 3: Write minimal implementation**

Create `src/lib/performance/workloadSchedule.ts` with date helpers using UTC midnight (`${ymd}T00:00:00Z`), Monday = `((getUTCDay() + 6) % 7)` days back (same as `trends.ts`). Friday = Monday + 4 days. `issueSpan`: if both actual dates parse and end >= start → not inferred; else if done → created + (resolution ?? updated); else if in_progress → created + rangeEnd; else null. `enumerateScheduleWeeks`: walk Mondays from monday of rangeStart while Monday <= rangeEnd. `barPlacement`: timeline is first Monday through last Friday inclusive day count; `leftPct` / `widthPct` from clip start/end inclusive days; return null if weeks empty or clip inverted.

Also export types used in Task 2 so names stay stable:

```typescript
export const NO_EPIC_KEY = "__no_epic__";
export const NO_EPIC_LABEL = "No epic";

export type ScheduleWorkflow = "done" | "in_progress" | "backlog";

export type LeanScheduleIssue = {
  assigneeId: number;
  issueKey: string;
  summary: string | null;
  statusName: string;
  projectKey: string | null;
  parentKey: string | null;
  parentSummary: string | null;
  parentType: string | null;
  actualStart: string | null;
  actualEnd: string | null;
  createdDate: string | null;
  resolutionDate: string | null;
  updatedDate: string | null;
  workflow: ScheduleWorkflow;
  points: number;
};

export type ScheduleTask = {
  issueKey: string;
  summary: string | null;
  status: string;
  points: number;
  start: string | null;
  end: string | null;
  inferred: boolean;
  resolvedDate: string | null;
};

export type ScheduleEpic = { key: string; label: string; tasks: ScheduleTask[] };
export type SchedulePerson = { userId: number; name: string; epics: ScheduleEpic[] };
export type SchedulePayload = {
  weeks: { start: string; end: string }[];
  jira_browse_base: string | null;
  in_progress: SchedulePerson[];
  done: SchedulePerson[];
  todo: SchedulePerson[];
};
```

`resolvedDate` is for the Done list (`resolutionDate` ?? `updatedDate`). Spec list fields plus this one extra display field.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run src/lib/performance/workloadSchedule.test.ts`

Expected: PASS.

- [ ] **Step 5: Commit** (only if the user asked)

```bash
git add src/lib/performance/workloadSchedule.ts src/lib/performance/workloadSchedule.test.ts
git commit -m "feat: add workload schedule span and week helpers."
```

---

### Task 2: Build person → epic trees and split buckets

**Files:**
- Modify: `src/lib/performance/workloadSchedule.ts`
- Modify: `src/lib/performance/workloadSchedule.test.ts`

**Interfaces:**
- Consumes: Task 1 types; `WorkloadLock` from `./workload`
- Produces:
  - `epicBucket(parentKey: string | null, parentSummary: string | null, parentType: string | null): { key: string; label: string }`
  - `toLeanScheduleIssue(issue: { assigneeId: number | null; issueKey: string; summary: string | null; statusName: string; projectKey: string | null; parentKey: string | null; parentSummary: string | null; parentType: string | null; actualStart: string | null; actualEnd: string | null; createdDate: string | null; resolutionDate: string | null; updatedDate: string | null; excluded?: boolean }, workflow: ScheduleWorkflow, points: number): LeanScheduleIssue | null` — returns null if `assigneeId` is null
  - `buildSchedule(args: { issues: LeanScheduleIssue[]; namesByUserId: Map<number, string>; squadByUserId: Map<number, string | null>; lock: WorkloadLock; rangeStart: string; rangeEnd: string; jiraBrowseBase: string | null }): SchedulePayload`

Lock: keep an issue if `(lock.squad === null || label(squadByUserId.get(assigneeId)) === lock.squad)` AND `(lock.project === null || label(projectKey) === lock.project)` where `label` is the same Unassigned trim as `workload.ts` (`(raw ?? "").trim() || "Unassigned"`).

In progress / done: `issueSpan` non-null AND `spansOverlap`. Todo: `workflow === "backlog"`, task `start`/`end` null, `inferred` false, `resolvedDate` null.

Sort: people by `name.localeCompare`; epics by label with `NO_EPIC_KEY` last; in_progress/done tasks by `(start ?? "")` then `issueKey`; todo tasks by `issueKey`.

- [ ] **Step 1: Write the failing tests**

Append to `workloadSchedule.test.ts`:

```typescript
import { buildSchedule, epicBucket, NO_EPIC_KEY, NO_EPIC_LABEL, toLeanScheduleIssue } from "./workloadSchedule";
import type { LeanScheduleIssue } from "./workloadSchedule";

describe("epicBucket", () => {
  it("groups Epic parents", () => {
    expect(epicBucket("AF-9", "OMS UI", "Epic")).toEqual({ key: "AF-9", label: "OMS UI" });
    expect(epicBucket("AF-9", "OMS UI", " epic ")).toEqual({ key: "AF-9", label: "OMS UI" });
  });
  it("uses the key when summary is blank", () => {
    expect(epicBucket("AF-9", null, "Epic")).toEqual({ key: "AF-9", label: "AF-9" });
  });
  it("buckets everything else as No epic", () => {
    expect(epicBucket("AF-1", "Story", "Story")).toEqual({ key: NO_EPIC_KEY, label: NO_EPIC_LABEL });
    expect(epicBucket(null, null, null)).toEqual({ key: NO_EPIC_KEY, label: NO_EPIC_LABEL });
  });
});

describe("toLeanScheduleIssue", () => {
  it("skips unassigned", () => {
    expect(
      toLeanScheduleIssue(
        { assigneeId: null, issueKey: "AF-1", summary: "x", statusName: "In Progress", projectKey: "AF",
          parentKey: null, parentSummary: null, parentType: null, actualStart: null, actualEnd: null,
          createdDate: "2026-02-23", resolutionDate: null, updatedDate: null },
        "in_progress",
        5
      )
    ).toBeNull();
  });
});

function lean(over: Partial<LeanScheduleIssue> & Pick<LeanScheduleIssue, "assigneeId" | "issueKey" | "workflow">): LeanScheduleIssue {
  return {
    summary: "task",
    statusName: "In Progress",
    projectKey: "AF",
    parentKey: "E-1",
    parentSummary: "Enhance OMS UI",
    parentType: "Epic",
    actualStart: null,
    actualEnd: null,
    createdDate: "2026-02-23",
    resolutionDate: null,
    updatedDate: "2026-02-24",
    points: 3,
    ...over,
  };
}

describe("buildSchedule", () => {
  const names = new Map([[1, "Alice"], [2, "Bob"]]);
  const squads = new Map<number, string | null>([[1, "Checkout"], [2, "Discovery"]]);
  const range = { rangeStart: "2026-02-23", rangeEnd: "2026-03-06", jiraBrowseBase: "https://jira.example" as string | null };
  const lockAll = { squad: null, project: null };

  it("splits workflow into three cards and nests epic → task", () => {
    const out = buildSchedule({
      issues: [
        lean({ assigneeId: 1, issueKey: "AF-10", workflow: "in_progress" }),
        lean({ assigneeId: 1, issueKey: "AF-11", workflow: "done", statusName: "Done", resolutionDate: "2026-02-27" }),
        lean({ assigneeId: 1, issueKey: "AF-12", workflow: "backlog", statusName: "To Do", parentKey: null, parentType: null }),
      ],
      namesByUserId: names,
      squadByUserId: squads,
      lock: lockAll,
      ...range,
    });
    expect(out.jira_browse_base).toBe("https://jira.example");
    expect(out.weeks[0]).toEqual({ start: "2026-02-23", end: "2026-02-27" });
    expect(out.in_progress).toHaveLength(1);
    expect(out.in_progress[0].epics[0].tasks.map((t) => t.issueKey)).toEqual(["AF-10"]);
    expect(out.in_progress[0].epics[0].tasks[0].inferred).toBe(true);
    expect(out.done[0].epics[0].tasks[0]).toMatchObject({
      issueKey: "AF-11",
      resolvedDate: "2026-02-27",
      inferred: true,
    });
    expect(out.todo[0].epics[0]).toMatchObject({ key: NO_EPIC_KEY, label: NO_EPIC_LABEL });
    expect(out.todo[0].epics[0].tasks[0]).toMatchObject({
      issueKey: "AF-12",
      start: null,
      end: null,
      inferred: false,
    });
  });

  it("omits a person from a card with no matching issues", () => {
    const out = buildSchedule({
      issues: [lean({ assigneeId: 1, issueKey: "AF-10", workflow: "in_progress" })],
      namesByUserId: names,
      squadByUserId: squads,
      lock: lockAll,
      ...range,
    });
    expect(out.done).toEqual([]);
    expect(out.todo).toEqual([]);
  });

  it("applies squad AND project lock", () => {
    const out = buildSchedule({
      issues: [
        lean({ assigneeId: 1, issueKey: "AF-10", workflow: "in_progress", projectKey: "AF" }),
        lean({ assigneeId: 1, issueKey: "CK-1", workflow: "in_progress", projectKey: "CHECK" }),
        lean({ assigneeId: 2, issueKey: "AF-99", workflow: "in_progress", projectKey: "AF" }),
      ],
      namesByUserId: names,
      squadByUserId: squads,
      lock: { squad: "Checkout", project: "AF" },
      ...range,
    });
    expect(out.in_progress).toHaveLength(1);
    expect(out.in_progress[0].name).toBe("Alice");
    expect(out.in_progress[0].epics[0].tasks.map((t) => t.issueKey)).toEqual(["AF-10"]);
  });

  it("drops done that does not overlap the range", () => {
    const out = buildSchedule({
      issues: [
        lean({
          assigneeId: 1,
          issueKey: "AF-11",
          workflow: "done",
          createdDate: "2025-01-01",
          resolutionDate: "2025-01-02",
        }),
      ],
      namesByUserId: names,
      squadByUserId: squads,
      lock: lockAll,
      ...range,
    });
    expect(out.done).toEqual([]);
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run src/lib/performance/workloadSchedule.test.ts`

Expected: FAIL on missing `buildSchedule` / `epicBucket`.

- [ ] **Step 3: Implement `epicBucket`, `toLeanScheduleIssue`, `buildSchedule`**

`epicBucket`: if `(parentType ?? "").trim().toLowerCase() === "epic"` and `(parentKey ?? "").trim()`, `{ key: trimmed key, label: trimmed summary || key }`; else No epic.

`buildSchedule`: filter by lock; bucket by workflow; for in_progress/done require span + overlap, set task start/end from span, `resolvedDate` from `ymdPart(resolutionDate) ?? ymdPart(updatedDate)`; todo as specified; group Map userId → epic key → tasks; name fallback `"User ${id}"` if missing from the map.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run src/lib/performance/workloadSchedule.test.ts`

Expected: PASS.

- [ ] **Step 5: Commit** (only if the user asked)

```bash
git add src/lib/performance/workloadSchedule.ts src/lib/performance/workloadSchedule.test.ts
git commit -m "feat: build workload schedule trees by person and epic."
```

---

### Task 3: Attach `schedule` on the Workload API

**Files:**
- Modify: `src/app/api/performance/workload/route.ts` (cache key `_v6` → `_v7`; cached build; JSON body)
- Modify: `src/app/api/performance/workload/route.test.ts`

**Interfaces:**
- Consumes: `toLeanScheduleIssue`, `buildSchedule` from `@/lib/performance/workloadSchedule`; `classifyStatus`, `effectiveSP` already imported; `cfg.jiraUrl`
- Produces: response field `schedule: SchedulePayload`

Inside the `cached` builder, after `throughput` is computed, also:

```typescript
const scheduleIssues = throughput
  .map((i) => toLeanScheduleIssue(i, classifyStatus(i, cfg), effectiveSP(i)))
  .filter((x): x is NonNullable<typeof x> => x != null);
```

Return `scheduleIssues` from the cached object (alongside `matrixIssues`, `peopleFull`, …).

After visibility + lock (same `visibleIdSet` as people), before `NextResponse.json`:

```typescript
const scopedScheduleIssues =
  visibleIds === null
    ? build.scheduleIssues
    : build.scheduleIssues.filter((i) => visibleIdSet.has(i.assigneeId));
const schedule = buildSchedule({
  issues: scopedScheduleIssues,
  namesByUserId: new Map(visibleUsers.map((u) => [u.id, u.name])),
  squadByUserId,
  lock,
  rangeStart: startDate,
  rangeEnd: resolvedEnd,
  jiraBrowseBase: cfg.jiraUrl || null,
});
```

`buildSchedule` applies the AND lock; do not pre-filter by lock in the route.

Strip trailing slash is already on `cfg.jiraUrl`. Pass `""` as null via `cfg.jiraUrl || null`.

- [ ] **Step 1: Write the failing route test**

In `route.test.ts`, add a case that feeds one in-progress `testIssue` through `loadIssuesCached` and asserts `schedule`. `testIssue` defaults `statusName: "To Do"` — override to in progress so `classifyStatus` with `testCfg` (category null, name pattern `"progress"`) matches:

```typescript
import { testIssue } from "@/lib/performance/test-fixtures";

it("includes schedule trees for in-progress, done, and todo", async () => {
  loadIssuesCached.mockResolvedValue({
    value: {
      issues: [
        testIssue({
          issueKey: "AF-10",
          statusName: "In Progress",
          statusCategory: "indeterminate",
          assigneeId: 1,
          createdDate: "2026-07-06",
          parentKey: "E-1",
          parentSummary: "Epic One",
          parentType: "Epic",
        }),
        testIssue({
          issueKey: "AF-11",
          statusName: "Done",
          statusCategory: "done",
          assigneeId: 1,
          createdDate: "2026-07-06",
          resolutionDate: "2026-07-08",
          parentKey: "E-1",
          parentSummary: "Epic One",
          parentType: "Epic",
        }),
        testIssue({
          issueKey: "AF-12",
          statusName: "To Do",
          statusCategory: "new",
          assigneeId: 1,
          createdDate: "2026-07-06",
        }),
      ],
      mode: "jira_table_history",
      latestCreatedDate: "2026-07-07",
    },
    refreshed: false,
    version: 1,
  });
  actorContext.cfg = testCfg({ cacheMinutesTeam: 0, jiraUrl: "https://jira.example" });
  const body = await (await call("start_date=2026-07-06&end_date=2026-07-17")).json();
  expect(body.schedule.jira_browse_base).toBe("https://jira.example");
  expect(body.schedule.weeks.length).toBeGreaterThan(0);
  expect(body.schedule.in_progress[0].epics[0].tasks[0].issueKey).toBe("AF-10");
  expect(body.schedule.done[0].epics[0].tasks[0].issueKey).toBe("AF-11");
  expect(body.schedule.todo[0].epics[0].tasks[0].issueKey).toBe("AF-12");
});
```

Keep the existing people-directory tests passing (they use empty `issues: []` — `schedule` buckets should be empty arrays, `weeks` still enumerated).

- [ ] **Step 2: Run the new test to verify it fails**

Run: `npx vitest run src/app/api/performance/workload/route.test.ts`

Expected: FAIL (`schedule` undefined) until the route is wired. Existing tests may still pass.

- [ ] **Step 3: Wire the route**

Change `logicalKey` to `` `performance:workload_v7:${startDate}:${endDate ?? ""}` ``.

Import `buildSchedule`, `toLeanScheduleIssue`. Add `scheduleIssues` to the cached return. Call `buildSchedule` after `resolvedEnd` is known. Put `schedule` on the JSON next to `matrix`.

If TypeScript complains that cached `build` has no `scheduleIssues`, the `_v7` bump plus the new field is the fix — do not read `_v6` entries.

- [ ] **Step 4: Run route tests**

Run: `npx vitest run src/app/api/performance/workload/route.test.ts src/lib/performance/workloadSchedule.test.ts`

Expected: PASS.

- [ ] **Step 5: Commit** (only if the user asked)

```bash
git add src/app/api/performance/workload/route.ts src/app/api/performance/workload/route.test.ts
git commit -m "feat: return people × epic schedule on the workload API."
```

---

### Task 4: Schedule cards UI (Gantt + two lists)

**Files:**
- Create: `src/components/performance/WorkloadScheduleCards.tsx`

**Interfaces:**
- Consumes: `SchedulePayload`, `SchedulePerson` from `@/lib/performance/workloadSchedule`; `barPlacement`
- Produces: `WorkloadScheduleCards({ schedule: SchedulePayload; loading: boolean })`

No Vitest for the React file (helpers already cover bar math). Visual check is Task 5.

- [ ] **Step 1: Add the component**

Card chrome: `className="bg-white rounded-xl shadow-sm px-6 py-5"` like the matrix. Headings exactly:

- `In progress · people × epic`
- `Done · people × epic`
- `To do · people × epic`

Empty copy:

- In progress: `No in-progress work in this lock.`
- Done: `No completed work in this lock.`
- To do: `No to-do work in this lock.`

**Tree:** `<button>` chevron + name. Default `expanded` Sets empty (`useState<Set<string>>`). Keys: `p:${userId}`, `e:${userId}:${epicKey}`. Click toggles only that key.

**In progress Gantt:** outer `overflow-x-auto`. Grid: left column min 280px sticky (`sticky left-0 z-10 bg-white`) with person/epic/task labels; right side `display: grid` with `gridTemplateColumns: repeat(${weeks.length}, minmax(72px, 1fr))`. Header row: each week two lines (`Week start` date, `Week end` date), `text-[11px]`. Person/epic/task rows: relative bar track `h-6 bg-slate-50`. Bar `position: absolute; top: 4px; height: 16px; border-radius: 2px; left: ${leftPct}%; width: ${widthPct}%`. Actual fill `#34d399`; inferred `#86efac` (lighter) and `title="Inferred from created date"`. Person/epic bar = `clipSpan` of min child start / max child end (ignore nulls) then `barPlacement`. Task rows only render when person **and** epic are expanded. Epic rows when person expanded. Person row always (collapsed still shows union bar).

Issue key: if `jira_browse_base`, `<a href={`${base}/browse/${key}`} target="_blank" rel="noreferrer">`; else `<span>`.

**Done / To do:** no week grid. Indent epic under person, task under epic. Done task line: `KEY  summary  resolvedDate`. To do: `KEY  summary  status`. `tabular-nums` / `text-sm` to match Workload tables.

`loading` → `opacity-50` on card bodies like the matrix `tbody`.

Export types from the lib; do not duplicate `SchedulePayload` in the component file.

- [ ] **Step 2: Typecheck the new file**

Run: `npx tsc --noEmit --pretty false 2>&1 | rg "WorkloadScheduleCards" || true`

Expected: no errors in that file (project may have unrelated noise — only fix errors you introduced).

- [ ] **Step 3: Commit** (only if the user asked)

```bash
git add src/components/performance/WorkloadScheduleCards.tsx
git commit -m "feat: render workload people × epic Gantt and lists."
```

---

### Task 5: Mount cards on WorkloadView

**Files:**
- Modify: `src/components/performance/WorkloadView.tsx` (`ApiResponse` type; insert after the WIP grid `</div>` that wraps the matrix, before the utilization mix section)

**Interfaces:**
- Consumes: `WorkloadScheduleCards`; `SchedulePayload` (import type)
- Produces: cards visible iff `data?.schedule` and `!data.meta?.empty_reason`

- [ ] **Step 1: Extend `ApiResponse`**

```typescript
import type { SchedulePayload } from "@/lib/performance/workloadSchedule";
```

Add `schedule?: SchedulePayload;` on `ApiResponse`.

After the WIP grid card (the block whose `h2` is `WIP story points · squad × Jira project`), insert:

```tsx
{data?.schedule && !data.meta?.empty_reason ? (
  <WorkloadScheduleCards schedule={data.schedule} loading={loading} />
) : null}
```

Do not change matrix click/lock behavior.

- [ ] **Step 2: Run helper + route tests**

Run: `npx vitest run src/lib/performance/workloadSchedule.test.ts src/app/api/performance/workload/route.test.ts src/lib/performance/workload.test.ts`

Expected: PASS.

- [ ] **Step 3: Manual / verify**

If driving the app: Engineering → Workload, applied date range with Jira data. Confirm matrix unchanged; three cards under it; people collapsed with a green/light bar; expand person → epics → tasks; Done/To do lists; squad/project lock filters the trees; page-level empty state hides the cards.

- [ ] **Step 4: Commit** (only if the user asked)

```bash
git add src/components/performance/WorkloadView.tsx
git commit -m "feat: show people × epic schedule under the WIP matrix."
```

---

## Spec coverage

| Spec item | Task |
| --- | --- |
| Span actual vs inferred, backlog null | 1 |
| Overlap, clip, Mon–Fri weeks | 1 |
| Trees, No epic, lock AND, omit empty people | 2 |
| API `schedule`, cache `_v7`, `jira_browse_base` | 3 |
| Gantt + lists, collapsed default, inferred fill | 4 |
| Under matrix, hide if empty/missing schedule | 5 |
| Out of scope (sprints, drag, star-schema dates) | not scheduled |
