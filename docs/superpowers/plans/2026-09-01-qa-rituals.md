# QA Rituals Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a QA nav group and a read-only `/qa/rituals` page that groups synced Jira ritual tickets and bugs/defects by epic, with a four-stage hour strip (pipeline + in-progress).

**Architecture:** Pure classify/hours helpers in `src/lib/performance/qaRituals.ts`. Thin `GET /api/qa/rituals` loads the same cached issue set and visibility slice as Workload, then runs those helpers. Settings hold six title-substring keys. No capture form, no live JQL.

**Tech Stack:** Next.js App Router, Vitest, existing `NormIssue` / `loadIssuesCached` / `formatDuration` / `epicBucket`.

## Global Constraints

- Infer only from already-synced Jira. No capture form, no comment mining, no live JQL.
- Same roles as Engineering deep links: admin, manager, supervisor (`canViewEngineeringSections`).
- Duration labels use existing `formatDuration` only (`3.2h` / `1.2d` / `12m`). Null or ≤0 → `—`.
- Calendar math is Jakarta Y-M-D inclusive; ticket calendar seconds = clipped inclusive days × 86400.
- Type (bug/defect) wins over a ritual title match.
- Unmatched titles are not ritual work (no Other column).
- Reuse `epicBucket` / `NO_EPIC_KEY` / `NO_EPIC_LABEL` from `workloadSchedule.ts`.
- Spec: `docs/superpowers/specs/2026-09-01-qa-rituals-design.md`.

---

## File map

- Create: `src/lib/performance/qaRituals.ts` — classify, spans, `buildQaRituals`
- Create: `src/lib/performance/qaRituals.test.ts`
- Create: `src/app/api/qa/rituals/route.ts`
- Create: `src/app/api/qa/rituals/route.test.ts`
- Create: `src/app/(authenticated)/qa/rituals/page.tsx`
- Create: `src/components/performance/QaRitualsView.tsx`
- Modify: `src/lib/nav.ts`, `src/lib/nav.test.ts`
- Modify: `src/components/AppHeader.tsx` — QA group icon
- Modify: `src/lib/settings.ts` — six default match strings
- Modify: `src/components/GeneralSettingsForm.tsx` — QA rituals field group

---

### Task 1: QA nav group

**Files:**
- Modify: `src/lib/nav.ts`
- Modify: `src/lib/nav.test.ts`
- Modify: `src/components/AppHeader.tsx`
- Test: `src/lib/nav.test.ts`

**Interfaces:**
- Consumes: `canViewEngineeringSections`, existing `buildNav` / `resolveActiveGroup`
- Produces: nav group `id: "qa"`, item `{ label: "Rituals", href: "/qa/rituals", hint: "TE/QA stage time and bugs per epic" }`; `resolveActiveGroup("/qa/…") === "qa"`

- [ ] **Step 1: Write the failing tests**

Append to `src/lib/nav.test.ts`:

```ts
  it("shows a QA Rituals item to engineering-section roles", () => {
    for (const role of ["admin", "manager", "supervisor"] as const) {
      const qa = buildNav(role, true).find((group) => group.id === "qa");
      expect(qa?.label).toBe("QA");
      expect(qa?.items).toContainEqual({
        label: "Rituals",
        href: "/qa/rituals",
        hint: "TE/QA stage time and bugs per epic",
      });
    }
  });

  it("hides the QA group from roles that cannot see Engineering sections", () => {
    expect(buildNav("user", false).some((group) => group.id === "qa")).toBe(false);
  });

  it("does not put Rituals under Engineering", () => {
    const engineering = buildNav("admin", true).find((group) => group.id === "engineering");
    expect(engineering?.items.some((item) => item.href === "/qa/rituals")).toBe(false);
  });
```

Add to the existing `resolveActiveGroup` tests if present; otherwise add:

```ts
import { buildNav, resolveActiveGroup } from "@/lib/nav";

// in the same file:
it("marks /qa paths as the QA group", () => {
  expect(resolveActiveGroup("/qa/rituals")).toBe("qa");
  expect(resolveActiveGroup("/performance/workload")).toBe("engineering");
  expect(resolveActiveGroup("/settings")).toBe("settings");
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run src/lib/nav.test.ts`

Expected: FAIL — no `qa` group / `resolveActiveGroup` still undefined for `/qa`.

- [ ] **Step 3: Implement nav**

In `src/lib/nav.ts` `buildNav`, after the Engineering group is pushed, if `canViewEngineeringSections(role)`:

```ts
  if (canViewEngineeringSections(role)) {
    groups.push({
      id: "qa",
      label: "QA",
      items: [
        {
          label: "Rituals",
          href: "/qa/rituals",
          hint: "TE/QA stage time and bugs per epic",
        },
      ],
    });
  }
```

In `resolveActiveGroup`:

```ts
  if (pathname.startsWith("/qa")) return "qa";
```

(Keep `/settings` and the engineering prefixes unchanged.)

In `src/components/AppHeader.tsx` `GROUP_ICONS`, add a `qa` icon (clipboard/list SVG is fine; must not reuse the Engineering bar-chart). Example:

```ts
const ClipboardIcon = (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <rect x="8" y="2" width="8" height="4" rx="1" />
    <path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2" />
  </svg>
);
// GROUP_ICONS: qa: ClipboardIcon
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run src/lib/nav.test.ts`

Expected: PASS. Existing Engineering/Settings cases still pass.

- [ ] **Step 5: Commit**

```bash
git add src/lib/nav.ts src/lib/nav.test.ts src/components/AppHeader.tsx
git commit -m "Add a QA nav group with a Rituals item."
```

---

### Task 2: Title and type classification

**Files:**
- Create: `src/lib/performance/qaRituals.ts`
- Create: `src/lib/performance/qaRituals.test.ts`

**Interfaces:**
- Consumes: `NormIssue` (`summary`, `typeName`); `PerfConfig` bug/defect name lists
- Produces:
  - `RitualBarId`, `RitualDetailId`, `RitualMatches`
  - `DEFAULT_QA_RITUAL_MATCHES`
  - `MATCH_SETTING_KEYS`
  - `ritualMatchesFromSettings(raw: Record<string, unknown>): RitualMatches`
  - `matchRitualDetail(summary: string | null, matches: RitualMatches): RitualDetailId | null`
  - `qualityKind(typeName: string | null, cfg: Pick<PerfConfig, "bugIssueTypeNames" | "defectIssueTypeNames">): "bug" | "defect" | null`
  - `detailBar(detail: RitualDetailId): RitualBarId`

- [ ] **Step 1: Write the failing tests**

Create `src/lib/performance/qaRituals.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { testCfg } from "./test-fixtures";
import {
  DEFAULT_QA_RITUAL_MATCHES,
  detailBar,
  matchRitualDetail,
  qualityKind,
  ritualMatchesFromSettings,
} from "./qaRituals";

describe("matchRitualDetail", () => {
  const m = DEFAULT_QA_RITUAL_MATCHES;

  it("matches case-insensitively by substring", () => {
    expect(matchRitualDetail("WIP: TEST DATA PREPARATION for AF-1", m)).toBe("prep");
    expect(matchRitualDetail("[test execution][positive scenario] login", m)).toBe("exec_positive");
  });

  it("uses first configured pattern when two would match", () => {
    const overlaps: typeof m = {
      ...m,
      prep: "Test",
      scenario: "Test Scenario creation",
    };
    expect(matchRitualDetail("Test Scenario creation", overlaps)).toBe("prep");
  });

  it("returns null when nothing matches", () => {
    expect(matchRitualDetail("Implement checkout API", m)).toBeNull();
    expect(matchRitualDetail(null, m)).toBeNull();
  });

  it("ignores an empty pattern", () => {
    expect(matchRitualDetail("Test data preparation", { ...m, prep: "" })).toBeNull();
  });
});

describe("detailBar", () => {
  it("rolls the three executions into testing", () => {
    expect(detailBar("exec_positive")).toBe("testing");
    expect(detailBar("exec_negative")).toBe("testing");
    expect(detailBar("exec_exploratory")).toBe("testing");
    expect(detailBar("prep")).toBe("prep");
    expect(detailBar("review")).toBe("review");
  });
});

describe("qualityKind", () => {
  const cfg = testCfg();
  it("matches bug and defect types case-insensitively", () => {
    expect(qualityKind("Bug", cfg)).toBe("bug");
    expect(qualityKind("bug", cfg)).toBe("bug");
    expect(qualityKind("Defect Sub-task", cfg)).toBe("defect");
    expect(qualityKind("Story", cfg)).toBeNull();
  });
});

describe("ritualMatchesFromSettings", () => {
  it("falls back to defaults and treats blank as off", () => {
    expect(ritualMatchesFromSettings({})).toEqual(DEFAULT_QA_RITUAL_MATCHES);
    expect(ritualMatchesFromSettings({ "performance.qa_ritual.match.prep": "  " }).prep).toBe("");
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/lib/performance/qaRituals.test.ts`

Expected: FAIL — module not found.

- [ ] **Step 3: Write minimal implementation**

Create `src/lib/performance/qaRituals.ts`:

```ts
import type { PerfConfig } from "./config";

export type RitualBarId = "prep" | "scenario" | "testing" | "review";
export type RitualDetailId =
  | "prep"
  | "scenario"
  | "exec_positive"
  | "exec_negative"
  | "exec_exploratory"
  | "review";

export type RitualMatches = Record<RitualDetailId, string>;

export const DEFAULT_QA_RITUAL_MATCHES: RitualMatches = {
  prep: "Test data preparation",
  scenario: "Test Scenario creation",
  exec_positive: "[Test Execution][Positive Scenario]",
  exec_negative: "[Test Execution][Negative Scenario]",
  exec_exploratory: "[Test Execution][Exploratory Scenario]",
  review: "[Review] Result Test Doc QA",
};

export const MATCH_SETTING_KEYS: Record<RitualDetailId, string> = {
  prep: "performance.qa_ritual.match.prep",
  scenario: "performance.qa_ritual.match.scenario",
  exec_positive: "performance.qa_ritual.match.exec_positive",
  exec_negative: "performance.qa_ritual.match.exec_negative",
  exec_exploratory: "performance.qa_ritual.match.exec_exploratory",
  review: "performance.qa_ritual.match.review",
};

const DETAIL_ORDER: RitualDetailId[] = [
  "prep",
  "scenario",
  "exec_positive",
  "exec_negative",
  "exec_exploratory",
  "review",
];

const BAR_ORDER: RitualBarId[] = ["prep", "scenario", "testing", "review"];

export function ritualMatchesFromSettings(raw: Record<string, unknown>): RitualMatches {
  const out = { ...DEFAULT_QA_RITUAL_MATCHES };
  for (const id of DETAIL_ORDER) {
    if (!Object.prototype.hasOwnProperty.call(raw, MATCH_SETTING_KEYS[id])) continue;
    const v = raw[MATCH_SETTING_KEYS[id]];
    out[id] = typeof v === "string" ? v.trim() : "";
  }
  return out;
}

export function matchRitualDetail(
  summary: string | null,
  matches: RitualMatches
): RitualDetailId | null {
  const hay = (summary ?? "").toLowerCase();
  if (!hay) return null;
  for (const id of DETAIL_ORDER) {
    const needle = matches[id].trim().toLowerCase();
    if (needle && hay.includes(needle)) return id;
  }
  return null;
}

export function detailBar(detail: RitualDetailId): RitualBarId {
  if (detail === "exec_positive" || detail === "exec_negative" || detail === "exec_exploratory") {
    return "testing";
  }
  return detail;
}

export function qualityKind(
  typeName: string | null,
  cfg: Pick<PerfConfig, "bugIssueTypeNames" | "defectIssueTypeNames">
): "bug" | "defect" | null {
  const t = (typeName ?? "").trim().toLowerCase();
  if (!t) return null;
  if (cfg.bugIssueTypeNames.some((n) => n.trim().toLowerCase() === t)) return "bug";
  if (cfg.defectIssueTypeNames.some((n) => n.trim().toLowerCase() === t)) return "defect";
  return null;
}
```

Leave aggregation exports for Task 3 in the same file (add them then). Task 2 only needs the functions above.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run src/lib/performance/qaRituals.test.ts`

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/performance/qaRituals.ts src/lib/performance/qaRituals.test.ts
git commit -m "Classify QA ritual titles and bug/defect types."
```

---

### Task 3: Hours, overlap, and epic aggregation

**Files:**
- Modify: `src/lib/performance/qaRituals.ts`
- Modify: `src/lib/performance/qaRituals.test.ts`
- Test: `src/lib/performance/qaRituals.test.ts`

**Interfaces:**
- Consumes: Task 2 functions; `epicBucket`, `spansOverlap`, `ymdPart`; `enumerateInclusiveYmd`, `formatDuration`; `isExcludedStatus`; `NormIssue`; `WorkloadLock`
- Produces: `buildQaRituals(args) => RitualEpic[]` plus exported types `RitualTicket`, `QualityTicket`, `StageCell`, `RitualEpic`, `BuildQaRitualsArgs`

Types (must match the spec / API):

```ts
export type RitualTicket = {
  issueKey: string;
  summary: string;
  status: string;
  assigneeName: string | null;
  detail: RitualDetailId;
  calendar_seconds: number;
  calendar_label: string;
  in_progress_seconds: number | null;
  in_progress_label: string | null;
};

export type QualityTicket = Omit<RitualTicket, "detail"> & { kind: "bug" | "defect" };

export type StageCell = {
  bar: RitualBarId;
  pipeline_seconds: number | null;
  pipeline_label: string | null;
  in_progress_sum_seconds: number | null;
  in_progress_sum_label: string | null;
};

export type RitualEpic = {
  key: string;
  label: string;
  stages: StageCell[];
  bug_count: number;
  defect_count: number;
  ritual: RitualTicket[];
  quality: QualityTicket[];
};

export type BuildQaRitualsArgs = {
  issues: NormIssue[];
  cfg: Pick<PerfConfig, "bugIssueTypeNames" | "defectIssueTypeNames" | "excludedStatusPatterns">;
  matches: RitualMatches;
  rangeStart: string;
  rangeEnd: string;
  lock: WorkloadLock;
  squadByUserId: Map<number, string | null>;
  visibleIdSet: Set<number> | null;
};
```

Rules to implement exactly:

1. Drop `excluded` or `isExcludedStatus`. Drop missing `createdDate` (`ymdPart` null).
2. Ticket span: start = created Y-M-D; end = resolution Y-M-D or `rangeEnd`; if end < start, one day on start.
3. Overlap: `spansOverlap(start, end, rangeStart, rangeEnd)`.
4. Clip: `clipStart = max(start, rangeStart)`, `clipEnd = min(end, rangeEnd)`.
5. Calendar seconds = `enumerateInclusiveYmd(clipStart, clipEnd).length * 86400`.
6. In-progress: `inProgressSeconds` if `> 0`, else null.
7. Visibility: if `visibleIdSet` is a Set and `assigneeId != null` and not in set → drop. Unassigned kept.
8. Project lock: when `lock.project`, issue `projectKey` trim must equal it.
9. Squad lock: when `lock.squad`, drop if no `assigneeId` or `squadByUserId` trimmed label (empty → `"Unassigned"`) ≠ lock.
10. `qualityKind` first; if set, quality only. Else ritual if `matchRitualDetail`. Else drop.
11. Stage pipeline: min clipStart → max clipEnd among tickets in that **bar**; seconds via inclusive days. Empty → null.
12. Stage in-progress sum: sum of non-null; all null → null.
13. `stages` always four cells in `BAR_ORDER`.
14. Ritual list order: `DETAIL_ORDER`. Quality: defects then bugs, then `issueKey`.
15. Sort epics by sum of non-null pipeline seconds desc, then label asc; `NO_EPIC_KEY` last.
16. Labels via `formatDuration`; never invent another format.

- [ ] **Step 1: Write the failing tests**

Append to `qaRituals.test.ts` (import `testIssue`, `buildQaRituals`, `NO_EPIC_KEY`):

```ts
import { testCfg, testIssue } from "./test-fixtures";
import { buildQaRituals, DEFAULT_QA_RITUAL_MATCHES } from "./qaRituals";
import { NO_EPIC_KEY } from "./workloadSchedule";

const range = { rangeStart: "2026-07-01", rangeEnd: "2026-07-31" };
const emptyLock = { squad: null, project: null };
const baseArgs = {
  cfg: testCfg(),
  matches: DEFAULT_QA_RITUAL_MATCHES,
  ...range,
  lock: emptyLock,
  squadByUserId: new Map<number, string | null>([[1, "Checkout"]]),
  visibleIdSet: null as Set<number> | null,
};

function build(issues: ReturnType<typeof testIssue>[], over: Partial<typeof baseArgs> = {}) {
  return buildQaRituals({ ...baseArgs, ...over, issues });
}

describe("buildQaRituals", () => {
  it("treats a Bug titled like a ritual as quality only", () => {
    const epics = build([
      testIssue({
        issueKey: "AF-9",
        summary: "Test data preparation",
        typeName: "Bug",
        createdDate: "2026-07-02",
        resolutionDate: "2026-07-03",
        parentKey: "E-1",
        parentSummary: "Cart",
        parentType: "Epic",
      }),
    ]);
    expect(epics[0].ritual).toEqual([]);
    expect(epics[0].bug_count).toBe(1);
    expect(epics[0].quality[0].kind).toBe("bug");
  });

  it("rolls three executions into one testing pipeline (not the sum of calendars)", () => {
    const epics = build([
      testIssue({
        issueKey: "AF-1",
        summary: "[Test Execution][Positive Scenario] a",
        createdDate: "2026-07-01",
        resolutionDate: "2026-07-10",
        parentKey: "E-1",
        parentSummary: "Cart",
        parentType: "Epic",
      }),
      testIssue({
        issueKey: "AF-2",
        summary: "[Test Execution][Negative Scenario] b",
        createdDate: "2026-07-05",
        resolutionDate: "2026-07-12",
        parentKey: "E-1",
        parentSummary: "Cart",
        parentType: "Epic",
      }),
    ]);
    const testing = epics[0].stages.find((s) => s.bar === "testing");
    // 1 Jul → 12 Jul inclusive = 12 days
    expect(testing?.pipeline_seconds).toBe(12 * 86400);
    expect(epics[0].ritual.map((t) => t.detail)).toEqual(["exec_positive", "exec_negative"]);
  });

  it("clips pre-range days and drops cancelled and out-of-range", () => {
    const epics = build([
      testIssue({
        issueKey: "AF-1",
        summary: "Test data preparation",
        createdDate: "2026-06-20",
        resolutionDate: "2026-07-02",
        parentKey: "E-1",
        parentSummary: "Cart",
        parentType: "Epic",
      }),
      testIssue({
        issueKey: "AF-2",
        summary: "Test data preparation",
        statusName: "Cancelled",
        excluded: true,
        createdDate: "2026-07-01",
        parentKey: "E-1",
        parentSummary: "Cart",
        parentType: "Epic",
      }),
      testIssue({
        issueKey: "AF-3",
        summary: "Test data preparation",
        createdDate: "2026-08-01",
        resolutionDate: "2026-08-02",
        parentKey: "E-1",
        parentSummary: "Cart",
        parentType: "Epic",
      }),
    ]);
    expect(epics[0].ritual).toHaveLength(1);
    expect(epics[0].ritual[0].calendar_seconds).toBe(2 * 86400); // Jul 1–2
  });

  it("sums in-progress and hides the small figure when all null", () => {
    const withIp = build([
      testIssue({
        issueKey: "AF-1",
        summary: "Test data preparation",
        createdDate: "2026-07-01",
        resolutionDate: "2026-07-02",
        inProgressSeconds: 3600,
        parentKey: "E-1",
        parentSummary: "Cart",
        parentType: "Epic",
      }),
      testIssue({
        issueKey: "AF-2",
        summary: "Test data preparation extra",
        createdDate: "2026-07-01",
        resolutionDate: "2026-07-02",
        inProgressSeconds: 7200,
        parentKey: "E-1",
        parentSummary: "Cart",
        parentType: "Epic",
      }),
    ]);
    expect(withIp[0].stages[0].in_progress_sum_seconds).toBe(10800);
    expect(withIp[0].stages[0].in_progress_sum_label).toBe("3h");

    const none = build([
      testIssue({
        issueKey: "AF-1",
        summary: "Test data preparation",
        createdDate: "2026-07-01",
        resolutionDate: "2026-07-02",
        inProgressSeconds: null,
        parentKey: "E-1",
        parentSummary: "Cart",
        parentType: "Epic",
      }),
    ]);
    expect(none[0].stages[0].in_progress_sum_seconds).toBeNull();
    expect(none[0].stages[0].in_progress_sum_label).toBeNull();
  });

  it("sorts slower pipeline first and keeps No epic last", () => {
    const epics = build([
      testIssue({
        issueKey: "AF-1",
        summary: "Test data preparation",
        createdDate: "2026-07-01",
        resolutionDate: "2026-07-02",
        parentKey: null,
        parentType: null,
      }),
      testIssue({
        issueKey: "AF-2",
        summary: "Test data preparation",
        createdDate: "2026-07-01",
        resolutionDate: "2026-07-10",
        parentKey: "E-1",
        parentSummary: "Cart",
        parentType: "Epic",
      }),
    ]);
    expect(epics.map((e) => e.key)).toEqual(["E-1", NO_EPIC_KEY]);
  });

  it("counts done bugs and defects on the chip", () => {
    const epics = build([
      testIssue({
        issueKey: "AF-1",
        summary: "boom",
        typeName: "Bug",
        statusName: "Done",
        createdDate: "2026-07-01",
        resolutionDate: "2026-07-02",
        parentKey: "E-1",
        parentSummary: "Cart",
        parentType: "Epic",
      }),
      testIssue({
        issueKey: "AF-2",
        summary: "leak",
        typeName: "Defect",
        statusName: "Done",
        createdDate: "2026-07-01",
        resolutionDate: "2026-07-02",
        parentKey: "E-1",
        parentSummary: "Cart",
        parentType: "Epic",
      }),
    ]);
    expect(epics[0].bug_count).toBe(1);
    expect(epics[0].defect_count).toBe(1);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/lib/performance/qaRituals.test.ts`

Expected: FAIL — `buildQaRituals` is not exported.

- [ ] **Step 3: Implement `buildQaRituals`**

Append to `qaRituals.ts` (keep Task 2 exports). Add imports: `enumerateInclusiveYmd`, `formatDuration` from `./dates`; `isExcludedStatus`, `NormIssue` from `./issues`; `epicBucket`, `NO_EPIC_KEY`, `spansOverlap`, `ymdPart` from `./workloadSchedule`; `WorkloadLock` from `./workload`. Implementation the implementer must complete, not stub:

```ts
const UNASSIGNED = "Unassigned";
const squadLabel = (raw: string | null | undefined) => (raw ?? "").trim() || UNASSIGNED;

function parseYmd(raw: string | null): string | null {
  return ymdPart(raw);
}

function ticketSpan(
  createdDate: string | null,
  resolutionDate: string | null,
  rangeEnd: string
): { start: string; end: string } | null {
  const start = parseYmd(createdDate);
  if (!start) return null;
  const resolved = parseYmd(resolutionDate);
  let end = resolved ?? rangeEnd;
  if (end < start) end = start;
  return { start, end };
}

function clip(start: string, end: string, rangeStart: string, rangeEnd: string): { start: string; end: string } {
  return {
    start: start > rangeStart ? start : rangeStart,
    end: end < rangeEnd ? end : rangeEnd,
  };
}

function inclusiveSeconds(start: string, end: string): number {
  return enumerateInclusiveYmd(start, end).length * 86400;
}

function durationPair(seconds: number | null): { seconds: number | null; label: string | null } {
  if (seconds == null || seconds <= 0) return { seconds: null, label: null };
  return { seconds, label: formatDuration(seconds) };
}

export function buildQaRituals(args: BuildQaRitualsArgs): RitualEpic[] {
  // Filter → classify → bucket by epicBucket → build stages/lists → sort.
  // Type wins over title. Unassigned kept unless squad lock is set.
  // visibleIdSet: null means all people; assigned-not-visible dropped; unassigned kept.
}
```

Fill the function body so every test in Step 1 passes. `formatDuration(86400)` is `"1d"`; `10800` is `"3h"`. Pipeline labels use the same helper.

Empty stages: `{ bar, pipeline_seconds: null, pipeline_label: null, in_progress_sum_seconds: null, in_progress_sum_label: null }`.

Ticket `summary` field on the payload: `(issue.summary ?? "").trim()` (may be `""`).

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run src/lib/performance/qaRituals.test.ts`

Expected: PASS (Task 2 + Task 3).

- [ ] **Step 5: Commit**

```bash
git add src/lib/performance/qaRituals.ts src/lib/performance/qaRituals.test.ts
git commit -m "Aggregate QA ritual hours and quality counts per epic."
```

---

### Task 4: Settings defaults and General settings fields

**Files:**
- Modify: `src/lib/settings.ts`
- Modify: `src/components/GeneralSettingsForm.tsx`
- Test: extend `src/lib/performance/qaRituals.test.ts` only if you add a guard that defaults match `MATCH_SETTING_KEYS`; otherwise this task is wired by Task 2’s `ritualMatchesFromSettings` + defaults already committed. Add one test that each `MATCH_SETTING_KEYS` value exists on `SETTING_DEFAULTS` with the same string as `DEFAULT_QA_RITUAL_MATCHES`.

**Interfaces:**
- Consumes: `MATCH_SETTING_KEYS`, `DEFAULT_QA_RITUAL_MATCHES`
- Produces: six keys in `SETTING_DEFAULTS`; Atlassian-tab group **QA rituals**

- [ ] **Step 1: Write the failing test**

In `qaRituals.test.ts`:

```ts
import { SETTING_DEFAULTS } from "@/lib/settings";
import { DEFAULT_QA_RITUAL_MATCHES, MATCH_SETTING_KEYS } from "./qaRituals";

it("settings defaults match the ritual substrings", () => {
  for (const id of Object.keys(MATCH_SETTING_KEYS) as (keyof typeof MATCH_SETTING_KEYS)[]) {
    expect(SETTING_DEFAULTS[MATCH_SETTING_KEYS[id]]).toBe(DEFAULT_QA_RITUAL_MATCHES[id]);
  }
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/lib/performance/qaRituals.test.ts -t "settings defaults"`

Expected: FAIL — keys missing on `SETTING_DEFAULTS`.

- [ ] **Step 3: Add defaults and the settings group**

In `src/lib/settings.ts` `SETTING_DEFAULTS` (near the quality type keys):

```ts
  "performance.qa_ritual.match.prep": "Test data preparation",
  "performance.qa_ritual.match.scenario": "Test Scenario creation",
  "performance.qa_ritual.match.exec_positive": "[Test Execution][Positive Scenario]",
  "performance.qa_ritual.match.exec_negative": "[Test Execution][Negative Scenario]",
  "performance.qa_ritual.match.exec_exploratory": "[Test Execution][Exploratory Scenario]",
  "performance.qa_ritual.match.review": "[Review] Result Test Doc QA",
```

In `GeneralSettingsForm.tsx`, insert **after** the "Quality issue types" group:

```ts
  {
    title: "QA rituals",
    tab: "Atlassian",
    fields: [
      {
        key: "performance.qa_ritual.match.prep",
        label: "Title — test data preparation",
        type: "text",
        hint: "Substring in the Jira summary. First match wins (prep → scenario → executions → review).",
      },
      { key: "performance.qa_ritual.match.scenario", label: "Title — test scenario creation", type: "text" },
      { key: "performance.qa_ritual.match.exec_positive", label: "Title — test execution (positive)", type: "text" },
      { key: "performance.qa_ritual.match.exec_negative", label: "Title — test execution (negative)", type: "text" },
      { key: "performance.qa_ritual.match.exec_exploratory", label: "Title — test execution (exploratory)", type: "text" },
      { key: "performance.qa_ritual.match.review", label: "Title — review test doc QA", type: "text" },
    ],
  },
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run src/lib/performance/qaRituals.test.ts -t "settings defaults"`

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/settings.ts src/components/GeneralSettingsForm.tsx src/lib/performance/qaRituals.test.ts
git commit -m "Add editable QA ritual title patterns in Settings."
```

---

### Task 5: `GET /api/qa/rituals`

**Files:**
- Create: `src/app/api/qa/rituals/route.ts`
- Create: `src/app/api/qa/rituals/route.test.ts`

**Interfaces:**
- Consumes: `parseYmdRange`, `loadActorContext`, `getCurrentUser`, `hasPermission`, `canViewEngineeringSections`, `loadIssuesCached`, `getAllSettings`, `cached` / `privateCacheControl`, `todayStr`, `buildQaRituals`, `ritualMatchesFromSettings`
- Produces: 200 `{ success: true, period: { start_date, end_date }, jira_browse_base, epics }`; 403 `{ success: false, message: "Forbidden." }`; 422 from `parseYmdRange`

- [ ] **Step 1: Write the failing route tests**

Create `src/app/api/qa/rituals/route.test.ts` modeled on `src/app/api/performance/workload/route.test.ts` mocks (`getCurrentUser`, `loadActorContext`, `loadIssuesCached`, `getSetting`/`getCacheVersion`/`getAllSettings`).

```ts
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { testCfg, testIssue, testJiraUser, testRoster, testUser } from "@/lib/performance/test-fixtures";
import type { ActorContext } from "@/lib/performance/actor";

vi.mock("@/lib/settings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/settings")>()),
  getCacheVersion: async () => 1,
  getAllSettings: async () => ({}),
}));

let actorContext: ActorContext;
vi.mock("@/lib/performance/actor", () => ({ loadActorContext: async () => actorContext }));

const loadIssuesCached = vi.fn();
vi.mock("@/lib/performance/issues", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/performance/issues")>()),
  loadIssuesCached: (...args: unknown[]) => loadIssuesCached(...args),
}));

const currentUser = vi.fn();
vi.mock("@/lib/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth")>()),
  getCurrentUser: () => currentUser(),
}));

const { GET } = await import("./route");

const ALICE = testJiraUser({ id: 1, name: "Alice", squad: "Checkout" });

function actor(): ActorContext {
  return {
    cfg: testCfg({ cacheMinutesTeam: 0, jiraUrl: "https://jira.example.com" }),
    jiraUsers: [ALICE],
    roster: testRoster({ 1: "QA" }),
    visibleIds: null,
  };
}

const call = (qs = "start_date=2026-07-01&end_date=2026-07-31") =>
  GET(new NextRequest(`http://localhost/api/qa/rituals?${qs}`));

beforeEach(() => {
  loadIssuesCached.mockReset();
  currentUser.mockReset();
  currentUser.mockResolvedValue(testUser({ role: "admin" }));
  actorContext = actor();
  loadIssuesCached.mockResolvedValue({
    value: {
      issues: [
        testIssue({
          issueKey: "AF-1",
          summary: "Test data preparation",
          createdDate: "2026-07-02",
          resolutionDate: "2026-07-03",
          parentKey: "E-1",
          parentSummary: "Cart",
          parentType: "Epic",
        }),
      ],
      mode: "jira_table_history",
      latestCreatedDate: "2026-07-07",
    },
    refreshed: false,
    version: 1,
  });
});

describe("GET /api/qa/rituals", () => {
  it("returns 403 when the role cannot see Engineering sections", async () => {
    currentUser.mockResolvedValue(testUser({ role: "user" }));
    const res = await call();
    expect(res.status).toBe(403);
    await expect(res.json()).resolves.toEqual({ success: false, message: "Forbidden." });
  });

  it("returns epics for an admin", async () => {
    const res = await call();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.period).toEqual({ start_date: "2026-07-01", end_date: "2026-07-31" });
    expect(body.jira_browse_base).toBe("https://jira.example.com");
    expect(Array.isArray(body.epics)).toBe(true);
    expect(body.epics[0].key).toBe("E-1");
    expect(body.epics[0].ritual[0].issueKey).toBe("AF-1");
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/app/api/qa/rituals/route.test.ts`

Expected: FAIL — cannot find `./route`.

- [ ] **Step 3: Implement the route**

`src/app/api/qa/rituals/route.ts`:

```ts
import { NextRequest, NextResponse } from "next/server";
import { parseYmdRange } from "@/lib/performance/dateRange";
import { loadActorContext } from "@/lib/performance/actor";
import { getCurrentUser, hasPermission } from "@/lib/auth";
import { canViewEngineeringSections } from "@/lib/nav";
import { todayStr } from "@/lib/performance/dates";
import { loadIssuesCached } from "@/lib/performance/issues";
import { cached, privateCacheControl } from "@/lib/performance/cache";
import { getAllSettings } from "@/lib/settings";
import { buildQaRituals, ritualMatchesFromSettings } from "@/lib/performance/qaRituals";
import type { WorkloadLock } from "@/lib/performance/workload";

export const maxDuration = 120;

export async function GET(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user || !hasPermission(user, "access_performance") || !canViewEngineeringSections(user.role)) {
    return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
  }

  const q = req.nextUrl.searchParams;
  const range = parseYmdRange(q);
  if (!range.ok) return range.response;
  const startDate = range.startDate;
  const resolvedEnd = range.endDate ?? todayStr();
  const refresh = q.get("refresh") === "true";
  const squadRaw = (q.get("squad") ?? "").trim();
  const projectRaw = (q.get("project") ?? "").trim();
  const lock: WorkloadLock = {
    squad: squadRaw && squadRaw !== "all" ? squadRaw : null,
    project: projectRaw && projectRaw !== "all" ? projectRaw : null,
  };

  try {
    const { cfg, jiraUsers, visibleIds } = await loadActorContext(user);
    const visibleUsers =
      visibleIds === null ? jiraUsers : jiraUsers.filter((u) => visibleIds.includes(u.id));
    const visibleIdSet = visibleIds === null ? null : new Set(visibleUsers.map((u) => u.id));
    const squadByUserId = new Map<number, string | null>(jiraUsers.map((u) => [u.id, u.squad]));
    const settings = await getAllSettings();
    const matches = ritualMatchesFromSettings(settings);

    const logicalKey = `performance:qa_rituals_v1:${startDate}:${resolvedEnd}`;
    const { value: issues, version } = await cached(
      logicalKey,
      cfg.cacheMinutesTeam,
      refresh,
      async () => (await loadIssuesCached(cfg, startDate, resolvedEnd, refresh)).value.issues
    );

    const epics = buildQaRituals({
      issues,
      cfg,
      matches,
      rangeStart: startDate,
      rangeEnd: resolvedEnd,
      lock,
      squadByUserId,
      visibleIdSet,
    });

    const res = NextResponse.json({
      success: true,
      period: { start_date: startDate, end_date: resolvedEnd },
      jira_browse_base: cfg.jiraUrl || null,
      epics,
    });
    res.headers.set("Cache-Control", privateCacheControl(cfg.cacheMinutesTeam));
    res.headers.set("X-Cache-Version", String(version));
    return res;
  } catch (error) {
    console.error("[qa/rituals]", error);
    return NextResponse.json({ success: false, message: "Failed to load rituals." }, { status: 500 });
  }
}
```

Apply lock **after** cache (lock is not in `logicalKey`); that matches Workload. `cached` must store the unfiltered issue list; `buildQaRituals` applies lock + visibility. If the implementer accidentally puts lock in the cache key, tests still pass — do not; follow Workload.

Note: `cached` currently wraps the issue array. Visibility/lock stay outside the `build()` callback.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run src/app/api/qa/rituals/route.test.ts src/lib/performance/qaRituals.test.ts`

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/app/api/qa/rituals/route.ts src/app/api/qa/rituals/route.test.ts
git commit -m "Serve QA ritual epics from synced Jira issues."
```

---

### Task 6: Rituals page and strip UI

**Files:**
- Create: `src/app/(authenticated)/qa/rituals/page.tsx`
- Create: `src/components/performance/QaRitualsView.tsx`

**Interfaces:**
- Consumes: API JSON from Task 5; `canViewEngineeringSections`; `defaultStartDate` / `localDateStr` like Workload
- Produces: `/qa/rituals` with eyebrow **QA**, `h1` **Rituals**, four-column strip, expand lists, Jira links

- [ ] **Step 1: Write the failing page-gate test**

There is no TSX test runner. Add a tiny server-page test is not worth a new harness. Instead add one nav assertion already done, and a **pure fill helper** used by the strip — add to `qaRituals.ts` / test:

```ts
export function stageFillRatio(pipelineSeconds: number | null, maxOnEpic: number): number {
  if (pipelineSeconds == null || pipelineSeconds <= 0 || maxOnEpic <= 0) return 0;
  return pipelineSeconds / maxOnEpic;
}
```

Test:

```ts
it("stageFillRatio is 0 for empty and 1 for the longest stage", () => {
  expect(stageFillRatio(null, 100)).toBe(0);
  expect(stageFillRatio(50, 100)).toBe(0.5);
  expect(stageFillRatio(100, 100)).toBe(1);
});
```

Run: `npx vitest run src/lib/performance/qaRituals.test.ts -t "stageFillRatio"`

Expected first run: FAIL if helper not added yet — add helper in this task’s Step 3 with the UI.

- [ ] **Step 2: Confirm helper fails (or skip if added in Task 3)**

If you already added `stageFillRatio` in Task 3, this step is a no-op pass.

- [ ] **Step 3: Implement page + view**

`src/app/(authenticated)/qa/rituals/page.tsx` — copy Workload’s user/`notFound`/semester default, render `<QaRitualsView defaultStartDate={start} />`.

`QaRitualsView.tsx` (client):

- URL query: `start_date`, `end_date`, `squad`, `project` (same Apply pattern as Workload — draft vs applied). If copying the full Workload filter chrome is too large, minimum is start/end date inputs + Apply that writes the search params, then `fetch(/api/qa/rituals?${applied})`.
- Header: `<p className="text-xs font-medium uppercase tracking-wide text-slate-500">QA</p>` and `<h1>Rituals</h1>`.
- Legend: `Long calendar + short in-progress ≈ waiting; both long ≈ heavy work.`
- Loading: list `opacity-60`. Error: one banner from `message`.
- Empty `epics`: “No ritual tickets or bugs/defects in this range.”
- Each epic collapsed by default (`useState<Set<string>>`). Click header toggles.
- Chip: `Bugs · {bug_count}` and `Defects · {defect_count}` (show zeros).
- Four columns labeled **Test data preparation**, **Test scenario creation**, **Testing**, **Review · test doc QA**. Large = `pipeline_label ?? "—"`. Small = `{in_progress_sum_label} in progress` only when label is non-null.
- Cell background: a light fill whose width is `stageFillRatio(cell.pipeline_seconds, maxPipeline) * 100%` (`max` of the four pipeline seconds on that epic).
- Open: ritual tickets grouped by `detail` (order: prep, scenario, then a Testing heading wrapping +/–/exploratory, then review). Omit empty groups. Then **Defects** then **Bugs**.
- Row: if `jira_browse_base`, `<a href={`${jira_browse_base}/browse/${issueKey}`}>`; else plain key. Then summary, status, assignee or `—`, `calendar_label`, `in_progress_label ?? "—"`.
- No edit controls.

Style: match Workload cards (`rounded-xl border border-slate-200 bg-white`, slate type). Do not invent a new palette.

- [ ] **Step 4: Run unit tests**

Run: `npx vitest run src/lib/nav.test.ts src/lib/performance/qaRituals.test.ts src/app/api/qa/rituals/route.test.ts`

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/app/\(authenticated\)/qa/rituals/page.tsx src/components/performance/QaRitualsView.tsx src/lib/performance/qaRituals.ts src/lib/performance/qaRituals.test.ts
git commit -m "Show QA ritual stage hours and bugs per epic."
```

---

## Self-review

**Spec coverage**

| Spec section | Task |
|---|---|
| QA nav + `resolveActiveGroup` | 1 |
| Title patterns, first match, type wins, Testing rollup | 2–3 |
| Settings six text keys + Atlassian group | 4 |
| Hours, clip, pipeline vs sum, sort, chip | 3 |
| `GET /api/qa/rituals` auth, cache, payload | 5 |
| Page, strip, expand, Jira links, legend, empty | 6 |
| Out of scope (form, live JQL, digest, Gantt) | not tasked |

**Placeholders:** none. `buildQaRituals` body is specified by numbered rules + tests; the implementer writes the loop, not a stub.

**Types:** `RitualEpic` / `RitualTicket` / `StageCell` names are identical in Task 3, Task 5 JSON, and Task 6 fetch types.
