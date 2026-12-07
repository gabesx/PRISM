# QA Rituals Epic Work Mix Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** On `/qa/rituals`, keep the four QA rings and add a ticket-count work mix (ritual / unmatched TE / defects / development / other) per project and per epic, using roster `isQaUser` for development vs TE.

**Architecture:** Extend the pure `buildQaRituals` classifier so leftover tickets are kept and bucketed by assignee QA/TE membership. The existing GET `/api/qa/rituals` passes `roster.divisionOf` and `jiraUsers` roles. The client rolls mix up the same way it rolls overall rings, and lists mix tickets with the existing in-progress overlay.

**Tech Stack:** Next.js App Router, Vitest, existing `NormIssue`, `isQaUser`, `effectiveSP`, `loadActorContext`.

**Spec:** `docs/superpowers/specs/2026-09-01-qa-rituals-epic-mix-design.md`

## Global Constraints

- Same URL `/qa/rituals` and `GET /api/qa/rituals`. No new route, nav item, or Settings keys.
- Four ritual rings stay (In Progress hours + ticket count). Mix metric is ticket count; SP sum is optional.
- Development = assigned and `isQaUser(division, role, cfg) === false`. Unmatched TE = assigned and QA/TE leftover. Other = unassigned. No ops/admin slice.
- Quality type wins over ritual title. Ritual (`ritualDetailForIssue`, including type `Test Execution`) wins over unmatched TE.
- Skip issue type `Epic` as a child. Still group by parent Epic via `epicBucket`.
- Done-epics filter still uses only `ritual` + `quality`. Mix-only epics appear when the filter is off and are not “done.”
- `testCfg()` defaults `qaDivisionNames` to `["QA"]` only. Mix tests that involve TE **must** pass `testCfg({ qaDivisionNames: ["QA", "TE"] })` so division `"TE"` is QA, matching production settings.
- Infer only from already-synced Jira. Do not widen ritual title needles in this plan.
- Duration labels stay `formatDuration`. Do not change changelog In Progress math.

## File map

- Modify: `src/lib/performance/qaRituals.ts` — mix types, classify leftover, `mix`/`other` on epics, `rollUpRitualMix`
- Modify: `src/lib/performance/qaRituals.test.ts`
- Modify: `src/app/api/qa/rituals/route.ts` — pass `divisionOf` + `roleByUserId`
- Modify: `src/app/api/qa/rituals/route.test.ts` — assert `mix` on the existing epic
- Modify: `src/components/performance/QaRitualsView.tsx` — mix bars, lists, overlay keys, empty copy

---

### Task 1: Mix types and assignee bucket

**Files:**
- Modify: `src/lib/performance/qaRituals.ts`
- Test: `src/lib/performance/qaRituals.test.ts`

**Interfaces:**
- Consumes: `isQaUser` from `./issues`, `PerfConfig`
- Produces:

```ts
export type MixSliceId = "ritual" | "unmatched_te" | "defect" | "development" | "other";
export type MixTicketKind = "unmatched_te" | "development" | "other";

export type MixCell = {
  id: MixSliceId;
  ticket_count: number;
  story_point_sum: number | null;
};

export type MixTicket = Omit<RitualTicket, "detail"> & { mix: MixTicketKind };

export const MIX_ORDER: MixSliceId[] = [
  "ritual",
  "unmatched_te",
  "defect",
  "development",
  "other",
];

export const MIX_LABELS: Record<MixSliceId, string> = {
  ritual: "QA ritual",
  unmatched_te: "Unmatched TE",
  defect: "Defects & bugs",
  development: "Development",
  other: "Other",
};

export function isEpicIssueType(typeName: string | null | undefined): boolean;

export function mixAssigneeBucket(
  assigneeId: number | null,
  divisionOf: Map<number, string>,
  roleByUserId: Map<number, string | null>,
  cfg: PerfConfig
): MixTicketKind;

export function mixCellsFromParts(parts: {
  ritual: { storyPoint: number | null; estimatedStoryPoint: number | null }[];
  unmatched_te: { storyPoint: number | null; estimatedStoryPoint: number | null }[];
  defect: { storyPoint: number | null; estimatedStoryPoint: number | null }[];
  development: { storyPoint: number | null; estimatedStoryPoint: number | null }[];
  other: { storyPoint: number | null; estimatedStoryPoint: number | null }[];
}): MixCell[];
```

`mixAssigneeBucket`: null assignee → `"other"`. Else `isQaUser(divisionOf.get(id) ?? null, roleByUserId.get(id) ?? null, cfg)` → `"unmatched_te"` if true, `"development"` if false.

`mixCellsFromParts`: always five cells in `MIX_ORDER`. `ticket_count` = array length. `story_point_sum`: for tickets where `storyPoint != null || estimatedStoryPoint != null`, add `effectiveSP`; if none qualify, `null` (do not sum zeros from fully missing SP).

- [ ] **Step 1: Write the failing tests**

Append to `src/lib/performance/qaRituals.test.ts` (import the new symbols; `testCfg` from fixtures):

```ts
describe("mixAssigneeBucket", () => {
  const cfg = testCfg({ qaDivisionNames: ["QA", "TE"] });
  const divisionOf = new Map<number, string>([
    [1, "TE"],
    [2, "BE"],
    [3, "PM"],
  ]);
  const roleByUserId = new Map<number, string | null>([
    [1, null],
    [2, null],
    [3, null],
    [4, null],
  ]);

  it("puts unassigned in other", () => {
    expect(mixAssigneeBucket(null, divisionOf, roleByUserId, cfg)).toBe("other");
  });

  it("puts QA/TE roster divisions in unmatched_te", () => {
    expect(mixAssigneeBucket(1, divisionOf, roleByUserId, cfg)).toBe("unmatched_te");
  });

  it("puts non-QA/TE assignees in development, including PM", () => {
    expect(mixAssigneeBucket(2, divisionOf, roleByUserId, cfg)).toBe("development");
    expect(mixAssigneeBucket(3, divisionOf, roleByUserId, cfg)).toBe("development");
  });

  it("treats assigned with no roster division as development", () => {
    expect(mixAssigneeBucket(4, divisionOf, roleByUserId, cfg)).toBe("development");
  });
});

describe("isEpicIssueType", () => {
  it("matches Epic case-insensitively", () => {
    expect(isEpicIssueType("Epic")).toBe(true);
    expect(isEpicIssueType(" epic ")).toBe(true);
    expect(isEpicIssueType("Task")).toBe(false);
  });
});

describe("mixCellsFromParts", () => {
  it("always emits five slices and nulls SP when none set", () => {
    const cells = mixCellsFromParts({
      ritual: [{ storyPoint: null, estimatedStoryPoint: null }],
      unmatched_te: [],
      defect: [],
      development: [],
      other: [],
    });
    expect(cells.map((c) => c.id)).toEqual(MIX_ORDER);
    expect(cells.find((c) => c.id === "ritual")).toEqual({
      id: "ritual",
      ticket_count: 1,
      story_point_sum: null,
    });
  });

  it("sums effective SP only on tickets that have a point field", () => {
    const cells = mixCellsFromParts({
      ritual: [],
      unmatched_te: [],
      defect: [],
      development: [
        { storyPoint: 3, estimatedStoryPoint: 2 },
        { storyPoint: null, estimatedStoryPoint: null },
      ],
      other: [],
    });
    expect(cells.find((c) => c.id === "development")).toEqual({
      id: "development",
      ticket_count: 2,
      story_point_sum: 3,
    });
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run src/lib/performance/qaRituals.test.ts`

Expected: FAIL — `mixAssigneeBucket` / `MIX_ORDER` / `mixCellsFromParts` / `isEpicIssueType` are not exported.

- [ ] **Step 3: Implement the helpers**

In `qaRituals.ts` add the types and functions above. Import `effectiveSP` and `isQaUser` from `./issues`.

```ts
export function isEpicIssueType(typeName: string | null | undefined): boolean {
  return (typeName ?? "").trim().toLowerCase() === "epic";
}

export function mixAssigneeBucket(
  assigneeId: number | null,
  divisionOf: Map<number, string>,
  roleByUserId: Map<number, string | null>,
  cfg: PerfConfig
): MixTicketKind {
  if (assigneeId == null) return "other";
  const division = divisionOf.get(assigneeId) ?? null;
  const role = roleByUserId.get(assigneeId) ?? null;
  return isQaUser(division, role, cfg) ? "unmatched_te" : "development";
}

function sliceSp(
  rows: { storyPoint: number | null; estimatedStoryPoint: number | null }[]
): number | null {
  let sum: number | null = null;
  for (const row of rows) {
    if (row.storyPoint == null && row.estimatedStoryPoint == null) continue;
    sum = (sum ?? 0) + effectiveSP(row);
  }
  return sum;
}

export function mixCellsFromParts(parts: {
  ritual: { storyPoint: number | null; estimatedStoryPoint: number | null }[];
  unmatched_te: { storyPoint: number | null; estimatedStoryPoint: number | null }[];
  defect: { storyPoint: number | null; estimatedStoryPoint: number | null }[];
  development: { storyPoint: number | null; estimatedStoryPoint: number | null }[];
  other: { storyPoint: number | null; estimatedStoryPoint: number | null }[];
}): MixCell[] {
  return MIX_ORDER.map((id) => ({
    id,
    ticket_count: parts[id].length,
    story_point_sum: sliceSp(parts[id]),
  }));
}
```

For `id === "defect"` the parts key is `defect`. TypeScript: `parts` keys must include all `MixSliceId` values; `ritual` is the key for the ritual array.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run src/lib/performance/qaRituals.test.ts`

Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/lib/performance/qaRituals.ts src/lib/performance/qaRituals.test.ts
git commit -m "$(cat <<'EOF'
Add QA ritual mix bucket helpers.

Roster QA/TE vs everyone else, plus unassigned Other, so epic mix can count non-ritual work.
EOF
)"
```

---

### Task 2: Keep leftover tickets on `buildQaRituals`

**Files:**
- Modify: `src/lib/performance/qaRituals.ts` (`BuildQaRitualsArgs`, `Classified`, `buildQaRituals`, `RitualEpic`)
- Test: `src/lib/performance/qaRituals.test.ts`

**Interfaces:**
- Consumes: `isEpicIssueType`, `mixAssigneeBucket`, `mixCellsFromParts`, existing `qualityKind` / `ritualDetailForIssue`
- Produces: `BuildQaRitualsArgs` adds `divisionOf: Map<number, string>` and `roleByUserId: Map<number, string | null>`. `RitualEpic` adds `mix: MixCell[]` and `other: MixTicket[]`.

Extend `Classified` with `mixKind: MixTicketKind | null` (null when ritual or quality). Acc adds `other: Classified[]`.

In the issue loop, after exclude/lock/span (unchanged):

```ts
    if (isEpicIssueType(issue.typeName)) continue;

    const ip = durationPair(issue.inProgressSeconds);
    const quality = qualityKind(issue.typeName, cfg);
    const detail = quality ? null : ritualDetailForIssue(issue.summary, issue.typeName, matches);
    const mixKind =
      quality || detail
        ? null
        : mixAssigneeBucket(issue.assigneeId, divisionOf, roleByUserId, cfg);
    if (!quality && !detail && !mixKind) continue;
```

(`mixKind` is always set when leftover, so the last continue is dead — omit it; leftover always has a mixKind.)

Push into `acc.quality` / `acc.ritual` / `acc.other` accordingly.

Map `acc.other` to `MixTicket` sorted by mix then `issueKey`. Build `mix` via `mixCellsFromParts` using `acc.ritual`, `acc.other` filtered by mix, `acc.quality` for defect.

Update the test helper `baseArgs`:

```ts
const baseArgs = {
  cfg: testCfg({ qaDivisionNames: ["QA", "TE"] }),
  matches: DEFAULT_QA_RITUAL_MATCHES,
  ...range,
  lock: emptyLock,
  squadByUserId: new Map<number, string | null>([[1, "Checkout"]]),
  visibleIdSet: null as Set<number> | null,
  divisionOf: new Map<number, string>(),
  roleByUserId: new Map<number, string | null>(),
};
```

Existing ritual/bug tests keep passing: they never hit leftover. Default `testIssue` `assigneeId: 1` with empty `divisionOf` would be development **only if** the ticket is not ritual/quality.

- [ ] **Step 1: Write the failing tests**

Inside `describe("buildQaRituals")`:

```ts
  const parent = {
    parentKey: "E-1",
    parentSummary: "Cart",
    parentType: "Epic" as const,
    createdDate: "2026-07-02",
    resolutionDate: "2026-07-03",
  };

  it("keeps a BE-assigned task as development", () => {
    const epics = build(
      [
        testIssue({
          issueKey: "FIN-910",
          summary: "[BE] Hybrid RESTLET wiring",
          typeName: "Task",
          assigneeId: 2,
          assigneeName: "Bimo",
          storyPoint: 5,
          estimatedStoryPoint: null,
          ...parent,
        }),
      ],
      {
        divisionOf: new Map([[2, "BE"]]),
        roleByUserId: new Map([[2, null]]),
      }
    );
    expect(epics).toHaveLength(1);
    expect(epics[0].ritual).toEqual([]);
    expect(epics[0].other[0]).toMatchObject({
      issueKey: "FIN-910",
      mix: "development",
    });
    expect(epics[0].mix.find((c) => c.id === "development")).toEqual({
      id: "development",
      ticket_count: 1,
      story_point_sum: 5,
    });
  });

  it("puts a TE task that is not a ritual title in unmatched_te", () => {
    const epics = build(
      [
        testIssue({
          issueKey: "FIN-897",
          summary: "[TE] Create Test Doc Implement HYBRID RESTLET",
          typeName: "Task",
          assigneeId: 1,
          ...parent,
        }),
      ],
      {
        divisionOf: new Map([[1, "TE"]]),
        roleByUserId: new Map([[1, null]]),
      }
    );
    expect(epics[0].ritual).toEqual([]);
    expect(epics[0].other[0].mix).toBe("unmatched_te");
    expect(epics[0].mix.find((c) => c.id === "unmatched_te")?.ticket_count).toBe(1);
    expect(epics[0].mix.find((c) => c.id === "ritual")?.ticket_count).toBe(0);
  });

  it("counts Test Execution as ritual even when assignee is TE", () => {
    const epics = build(
      [
        testIssue({
          issueKey: "FIN-898",
          summary: "[TE] Happy Flow - stock movement",
          typeName: "Test Execution",
          assigneeId: 1,
          ...parent,
        }),
      ],
      {
        divisionOf: new Map([[1, "TE"]]),
        roleByUserId: new Map([[1, null]]),
      }
    );
    expect(epics[0].ritual[0].detail).toBe("exec_other");
    expect(epics[0].other).toEqual([]);
    expect(epics[0].mix.find((c) => c.id === "ritual")?.ticket_count).toBe(1);
    expect(epics[0].mix.find((c) => c.id === "unmatched_te")?.ticket_count).toBe(0);
  });

  it("counts a BE-assigned bug in the defect mix slice, not development", () => {
    const epics = build(
      [
        testIssue({
          issueKey: "FIN-9",
          summary: "boom",
          typeName: "Bug",
          assigneeId: 2,
          ...parent,
        }),
      ],
      {
        divisionOf: new Map([[2, "BE"]]),
        roleByUserId: new Map([[2, null]]),
      }
    );
    expect(epics[0].quality[0].kind).toBe("bug");
    expect(epics[0].other).toEqual([]);
    expect(epics[0].mix.find((c) => c.id === "defect")?.ticket_count).toBe(1);
    expect(epics[0].mix.find((c) => c.id === "development")?.ticket_count).toBe(0);
  });

  it("puts unassigned leftover tasks in other", () => {
    const epics = build([
      testIssue({
        issueKey: "FIN-895",
        summary: "[]",
        typeName: "Task",
        assigneeId: null,
        assigneeName: null,
        ...parent,
      }),
    ]);
    expect(epics[0].other[0].mix).toBe("other");
  });

  it("does not list issue type Epic as a child", () => {
    const epics = build([
      testIssue({
        issueKey: "FIN-881",
        summary: "SHP Integration",
        typeName: "Epic",
        assigneeId: 2,
        parentKey: null,
        parentSummary: null,
        parentType: null,
        createdDate: "2026-07-02",
        resolutionDate: "2026-07-03",
      }),
    ]);
    expect(epics).toEqual([]);
  });
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run src/lib/performance/qaRituals.test.ts`

Expected: FAIL — leftover tickets still dropped; `mix` / `other` missing; `baseArgs` missing new maps.

- [ ] **Step 3: Implement builder changes**

Add `divisionOf` and `roleByUserId` to `BuildQaRitualsArgs`. Destructure them in `buildQaRituals`. Skip epic types. Keep leftover classified rows. Emit `other` and `mix` on each `RitualEpic`.

When mapping MixTicket, reuse `ticketTimes` and `classifyStatus` like ritual rows. `done` is still computed for overlay/lists; it does not affect mix membership.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run src/lib/performance/qaRituals.test.ts`

Expected: PASS (including older `buildQaRituals` cases).

- [ ] **Step 5: Commit**

```bash
git add src/lib/performance/qaRituals.ts src/lib/performance/qaRituals.test.ts
git commit -m "$(cat <<'EOF'
Keep non-ritual tickets on QA ritual epics.

Managers can see development and leftover TE on the same epic instead of empty mix.
EOF
)"
```

---

### Task 3: Roll-up mix and done-epic rules

**Files:**
- Modify: `src/lib/performance/qaRituals.ts`
- Test: `src/lib/performance/qaRituals.test.ts`

**Interfaces:**
- Consumes: `MixCell`, `MIX_ORDER`, `RitualEpic`
- Produces:

```ts
export function rollUpRitualMix(epics: RitualEpic[]): MixCell[];
```

Sum `ticket_count` per `id`. For `story_point_sum`: if every epic cell for that id is `null`, result `null`; else sum the non-null sums (treat missing cell sums as skip, not zero).

`isDoneRitualEpic` stays `[...epic.ritual, ...epic.quality]` only — do not read `other`. Confirm with tests that a development-only epic is not done, and `filterRitualEpics(epics, false)` keeps it.

- [ ] **Step 1: Write the failing tests**

```ts
describe("rollUpRitualMix", () => {
  it("sums ticket counts across epics", () => {
    const emptyMix = MIX_ORDER.map((id) => ({
      id,
      ticket_count: 0,
      story_point_sum: null,
    }));
    const epic = (over: Partial<RitualEpic>): RitualEpic => ({
      id: "AF:E-1",
      key: "E-1",
      label: "Cart",
      projectKey: "AF",
      stages: [],
      bug_count: 0,
      defect_count: 0,
      ritual: [],
      quality: [],
      other: [],
      mix: emptyMix,
      ...over,
    });
    const a = epic({
      mix: MIX_ORDER.map((id) =>
        id === "development"
          ? { id, ticket_count: 2, story_point_sum: 5 }
          : { id, ticket_count: 0, story_point_sum: null }
      ),
    });
    const b = epic({
      id: "AF:E-2",
      key: "E-2",
      mix: MIX_ORDER.map((id) =>
        id === "development"
          ? { id, ticket_count: 1, story_point_sum: null }
          : { id, ticket_count: 0, story_point_sum: null }
      ),
    });
    const rolled = rollUpRitualMix([a, b]);
    expect(rolled.find((c) => c.id === "development")).toEqual({
      id: "development",
      ticket_count: 3,
      story_point_sum: 5,
    });
  });
});
```

Extend `filterRitualEpics` describe:

```ts
  it("does not treat development-only epics as done, but keeps them when the filter is off", () => {
    const epics = build(
      [
        testIssue({
          issueKey: "FIN-910",
          summary: "[BE] wiring",
          typeName: "Task",
          assigneeId: 2,
          statusName: "Done",
          createdDate: "2026-07-02",
          resolutionDate: "2026-07-03",
          parentKey: "E-9",
          parentSummary: "Only dev",
          parentType: "Epic",
        }),
      ],
      {
        divisionOf: new Map([[2, "BE"]]),
        roleByUserId: new Map([[2, null]]),
      }
    );
    expect(isDoneRitualEpic(epics[0])).toBe(false);
    expect(filterRitualEpics(epics, false)).toHaveLength(1);
    expect(filterRitualEpics(epics, true)).toHaveLength(0);
  });
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run src/lib/performance/qaRituals.test.ts`

Expected: FAIL — `rollUpRitualMix` missing; development-only epic may currently fail `isDoneRitualEpic` already (empty ritual+quality → `tickets.length > 0` is false → not done). If `isDoneRitualEpic` already returns false, that assertion passes once `build` keeps the ticket (Task 2). The new test still belongs here as a regression lock.

- [ ] **Step 3: Implement `rollUpRitualMix`**

```ts
export function rollUpRitualMix(epics: RitualEpic[]): MixCell[] {
  return MIX_ORDER.map((id) => {
    let ticket_count = 0;
    let story_point_sum: number | null = null;
    for (const epic of epics) {
      const cell = epic.mix.find((c) => c.id === id);
      ticket_count += cell?.ticket_count ?? 0;
      if (cell?.story_point_sum != null) {
        story_point_sum = (story_point_sum ?? 0) + cell.story_point_sum;
      }
    }
    return { id, ticket_count, story_point_sum };
  });
}
```

Do not change `isDoneRitualEpic` unless tests show it counts `other` (it must not).

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run src/lib/performance/qaRituals.test.ts`

Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/lib/performance/qaRituals.ts src/lib/performance/qaRituals.test.ts
git commit -m "$(cat <<'EOF'
Roll up epic mix counts for the project header.

Done-epics still ignore development-only work so the filter stays a QA completion gate.
EOF
)"
```

---

### Task 4: Pass roster maps through the rituals API

**Files:**
- Modify: `src/app/api/qa/rituals/route.ts`
- Test: `src/app/api/qa/rituals/route.test.ts`

**Interfaces:**
- Consumes: `loadActorContext().roster.divisionOf`, `jiraUsers` (`id`, `role`)
- Produces: `buildQaRituals({ ..., divisionOf, roleByUserId })`. JSON `epics[].mix` and `epics[].other`.

```ts
    const roleByUserId = new Map<number, string | null>(
      jiraUsers.map((u) => [u.id, u.role])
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
      divisionOf: roster.divisionOf,
      roleByUserId,
    });
```

Destructure `roster` from `loadActorContext` (it already returns it; the route currently only takes `cfg`, `jiraUsers`, `visibleIds`).

- [ ] **Step 1: Write the failing assertion**

In `returns epics for an admin`, after `expect(body.epics[0].ritual[0].issueKey).toBe("AF-1")`:

```ts
    expect(body.epics[0].mix).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "ritual", ticket_count: 1 }),
        expect.objectContaining({ id: "development", ticket_count: 0 }),
      ])
    );
    expect(body.epics[0].other).toEqual([]);
```

The actor fixture already has `roster: testRoster({ 1: "QA" })` and Alice `id: 1`. Prep ticket is ritual, so mix ritual count 1.

Add a second test:

```ts
  it("includes development leftover tickets on the epic", async () => {
    actorContext = {
      ...actor(),
      jiraUsers: [testJiraUser({ id: 2, name: "Bimo", role: null })],
      roster: testRoster({ 2: "BE" }),
    };
    loadIssuesCached.mockResolvedValue({
      value: {
        issues: [
          testIssue({
            issueKey: "FIN-910",
            summary: "[BE] wiring",
            typeName: "Task",
            assigneeId: 2,
            assigneeName: "Bimo",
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
    const res = await call();
    const body = await res.json();
    expect(body.epics[0].other[0]).toMatchObject({ issueKey: "FIN-910", mix: "development" });
  });
```

Use `testCfg({ qaDivisionNames: ["QA", "TE"] })` on that actor so BE is not QA. Default `testCfg` has `qaDivisionNames: ["QA"]` only — BE is already not QA. Fine without override.

- [ ] **Step 2: Run the route test to verify it fails**

Run: `npx vitest run src/app/api/qa/rituals/route.test.ts`

Expected: FAIL — `buildQaRituals` called without new args (TypeScript/runtime) or leftover ticket missing until route wired. If Task 2 made `divisionOf` required, `tsc`/vitest fails at the route until Step 3.

- [ ] **Step 3: Wire `roster` and the two maps**

Update `route.ts` as in Interfaces.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run src/app/api/qa/rituals/route.test.ts src/lib/performance/qaRituals.test.ts`

Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/app/api/qa/rituals/route.ts src/app/api/qa/rituals/route.test.ts
git commit -m "$(cat <<'EOF'
Pass roster division into QA rituals.

The mix buckets can use the same QA/TE mapping as Team Performance.
EOF
)"
```

---

### Task 5: Mix bars and ticket counts on the Rituals page

**Files:**
- Modify: `src/components/performance/QaRitualsView.tsx`

**Interfaces:**
- Consumes: `RitualEpic.mix`, `RitualEpic.other`, `rollUpRitualMix`, `MIX_LABELS`, `MIX_ORDER`, `MixSliceId`, `applyInProgressOverlay`
- Produces: overall mix bar + per-epic mix bar; click lists tickets; rings still clickable; overlay fetch includes mix keys.

UI details (no new CSS library):

`MIX_COLORS` in the view (same slate/violet family as rings, distinct per slice):

```ts
const MIX_COLORS: Record<MixSliceId, string> = {
  ritual: "#7c3aed",
  unmatched_te: "#c026d3",
  defect: "#dc2626",
  development: "#2563eb",
  other: "#64748b",
};
```

**MixBar:** a `h-2.5` flex row of segments. Width percent = `ticket_count / total` (total = sum of five counts; if total 0, render nothing). Each segment is a `<button>` with `title={`${MIX_LABELS[id]} · ${count} tickets`}`. Legend under the bar: five labels with counts; show ` · ${sp} SP` only when `story_point_sum != null`.

**Overall:** after the four rings (keep rings), add mix bar titled `Work mix · {projectLabel}`. Clicking a mix slice sets `openOverallMix: MixSliceId | null` (separate from `openOverall` ring so one list at a time: selecting mix clears ring and vice versa). List:

- `ritual` → `epics.flatMap(e => e.ritual)` (after overlay)
- `defect` → `epics.flatMap(e => e.quality)`
- otherwise → `epics.flatMap(e => e.other).filter(t => t.mix === slice)`

**Epic card:** mix bar **above** the four rings. `openStage` becomes:

```ts
type OpenSlice =
  | { epicId: string; kind: "ring"; bar: RitualBarId }
  | { epicId: string; kind: "mix"; id: MixSliceId };
```

Ring caption: keep `No tickets` only when `count === 0`; when `count > 0` always `Show N tickets` / `Hide N tickets` even if hours are `—`. Add hours text on the donut as today.

**Overlay:** `visibleIssueKeys` must include `epic.other` keys:

```ts
.flatMap((epic) => [...epic.ritual, ...epic.quality, ...epic.other].map((t) => t.issueKey))
```

Apply `applyInProgressOverlay` to `other` the same way as ritual.

**Empty copy:** `"No tickets in this range."` (done-only copy unchanged).

Type the API `epics` with `mix` and `other` (default `[]` / empty mix if absent so the page does not crash mid-deploy).

No component unit test file exists for this view; verification is:

```bash
npx vitest run src/lib/performance/qaRituals.test.ts src/app/api/qa/rituals/route.test.ts
```

and a manual load of `/qa/rituals?start_date=2026-07-01&project=FIN` (user session on :3000, or verify-performance on 3017 — do not steal :3000).

- [ ] **Step 1: Extend the view types and overlay keys**

Update `ApiResponse` / local `RitualEpic` usage so `mix` and `other` are required after fetch. Include `other` in `visibleIssueKeys`. Overlay `other` before counting mix lists.

- [ ] **Step 2: Add MixBar and overall/epic click lists**

Implement MixBar + overall work mix + epic mix above rings. Mutual exclusion with ring open state.

- [ ] **Step 3: Empty copy and ring captions**

Replace `"No ritual tickets or bugs/defects in this range."` with `"No tickets in this range."`

- [ ] **Step 4: Run unit tests**

Run: `npx vitest run src/lib/performance/qaRituals.test.ts src/app/api/qa/rituals/route.test.ts`

Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/components/performance/QaRitualsView.tsx
git commit -m "$(cat <<'EOF'
Show epic work mix on QA Rituals.

Managers see ticket counts for ritual, leftover TE, defects, and development on the same page as the rings.
EOF
)"
```

---

## Spec coverage

| Spec item | Task |
|---|---|
| Skip Epic type as child | 2 |
| Quality → ritual → unmatched TE → development → other | 1–2 |
| `isQaUser` / roster, not `[BE]` prefixes | 1–2 |
| Five mix cells + SP sum rules | 1 |
| `mix` + `other` on `RitualEpic` | 2 |
| Route passes `divisionOf` / `roleByUserId` | 4 |
| Client `rollUpRitualMix` | 3 + 5 |
| Overlay includes mix keys | 5 |
| Done filter ignores mix-only | 3 |
| Rings stay; mix at project + epic; counts always | 5 |
| Empty copy | 5 |
| No new settings / no ops slice / no needle widening | (out of scope, no task) |
