import { describe, expect, it } from "vitest";
import {
  barPlacement,
  buildSchedule,
  clipSpan,
  enumerateScheduleWeeks,
  epicBucket,
  issueSpan,
  leaveBarsForGantt,
  NO_EPIC_KEY,
  NO_EPIC_LABEL,
  NO_PROJECT_KEY,
  NO_PROJECT_LABEL,
  NO_SQUAD_KEY,
  NO_SQUAD_LABEL,
  spansOverlap,
  toLeanScheduleIssue,
  weekdayHolidaysOnTrack,
  ymdPart,
  filterScheduleUpdatedInRange,
  countScheduleTasks,
  updatedActivityPeople,
  excludeWorkflow,
  pivotPeopleToEpics,
  pivotPeopleToProjects,
  pivotPeopleToSquads,
  countEpicGroupTasks,
  countGroupTasks,
  type SchedulePerson,
  type ScheduleTask,
} from "./workloadSchedule";
import type { LeanScheduleIssue } from "./workloadSchedule";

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

  it("infers backlog from created → range end", () => {
    expect(issueSpan({ ...base, workflow: "backlog" })).toEqual({
      start: "2026-02-23",
      end: rangeEnd,
      inferred: true,
    });
  });

  it("drops backlog without created", () => {
    expect(issueSpan({ ...base, workflow: "backlog", createdDate: null })).toBeNull();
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

  it("clips Saturday end to Friday within the ISO week column", () => {
    const placement = barPlacement("2026-02-23", "2026-02-28", weeks);
    expect(placement).toEqual({ leftPct: 0, widthPct: 50 });
  });

  it("keeps a Saturday-only bar on the track without overflowing", () => {
    const placement = barPlacement("2026-02-28", "2026-02-28", weeks);
    expect(placement).not.toBeNull();
    const { leftPct, widthPct } = placement!;
    expect(leftPct).toBeGreaterThanOrEqual(0);
    expect(leftPct).toBeLessThanOrEqual(100);
    expect(widthPct).toBeGreaterThanOrEqual(0);
    expect(widthPct).toBeLessThanOrEqual(100);
    expect(leftPct + widthPct).toBeLessThanOrEqual(100);
  });

  it("spans Wed week1 through Tue week2 across columns", () => {
    expect(barPlacement("2026-02-25", "2026-03-03", weeks)).toEqual({
      leftPct: 20,
      widthPct: 50,
    });
  });
});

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
      start: "2026-02-23",
      end: "2026-03-06",
      inferred: true,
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
      lock: { squad: ["Checkout"], project: ["AF"] },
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

  it("carries updatedDate on tasks", () => {
    const out = buildSchedule({
      issues: [lean({ assigneeId: 1, issueKey: "AF-10", workflow: "in_progress", updatedDate: "2026-02-25" })],
      namesByUserId: names,
      squadByUserId: squads,
      lock: lockAll,
      ...range,
    });
    expect(out.in_progress[0].epics[0].tasks[0].updatedDate).toBe("2026-02-25");
  });
});

describe("filterScheduleUpdatedInRange", () => {
  const names = new Map([[1, "Alice"]]);
  const squads = new Map<number, string | null>([[1, "Checkout"]]);
  const range = { rangeStart: "2026-02-23", rangeEnd: "2026-03-06", jiraBrowseBase: null as string | null };

  it("keeps only tasks updated inside the range and drops empty people", () => {
    const full = buildSchedule({
      issues: [
        lean({ assigneeId: 1, issueKey: "AF-10", workflow: "in_progress", updatedDate: "2026-02-25" }),
        lean({ assigneeId: 1, issueKey: "AF-11", workflow: "in_progress", updatedDate: "2026-01-01" }),
      ],
      namesByUserId: names,
      squadByUserId: squads,
      lock: { squad: null, project: null },
      ...range,
    });
    expect(countScheduleTasks(full)).toBe(2);
    const filtered = filterScheduleUpdatedInRange(full, range.rangeStart, range.rangeEnd);
    expect(filtered.in_progress[0].epics[0].tasks.map((t) => t.issueKey)).toEqual(["AF-10"]);
    expect(countScheduleTasks(filtered)).toBe(1);
  });

  it("merges statuses into one tree for updated activity", () => {
    const full = buildSchedule({
      issues: [
        lean({ assigneeId: 1, issueKey: "AF-10", workflow: "in_progress", updatedDate: "2026-02-25" }),
        lean({ assigneeId: 1, issueKey: "AF-11", workflow: "done", resolutionDate: "2026-02-27", updatedDate: "2026-02-27" }),
        lean({ assigneeId: 1, issueKey: "AF-12", workflow: "backlog", parentKey: null, parentType: null, updatedDate: "2026-02-24" }),
        lean({ assigneeId: 1, issueKey: "AF-99", workflow: "in_progress", updatedDate: "2026-01-01" }),
      ],
      namesByUserId: names,
      squadByUserId: squads,
      lock: { squad: null, project: null },
      ...range,
    });
    const people = updatedActivityPeople(full, range.rangeStart, range.rangeEnd);
    expect(people).toHaveLength(1);
    const keys = people[0].epics.flatMap((e) => e.tasks.map((t) => t.issueKey)).sort();
    expect(keys).toEqual(["AF-10", "AF-11", "AF-12"]);
  });

  it("can drop backlog from the updated activity tree", () => {
    const full = buildSchedule({
      issues: [
        lean({ assigneeId: 1, issueKey: "AF-10", workflow: "in_progress", updatedDate: "2026-02-25" }),
        lean({ assigneeId: 1, issueKey: "AF-12", workflow: "backlog", parentKey: null, parentType: null, updatedDate: "2026-02-24" }),
      ],
      namesByUserId: names,
      squadByUserId: squads,
      lock: { squad: null, project: null },
      ...range,
    });
    const people = excludeWorkflow(
      updatedActivityPeople(full, range.rangeStart, range.rangeEnd),
      "backlog"
    );
    expect(people[0].epics.flatMap((e) => e.tasks.map((t) => t.issueKey))).toEqual(["AF-10"]);
  });
});

describe("pivotPeopleToEpics", () => {
  it("groups people under shared epics", () => {
    const people: SchedulePerson[] = [
      {
        userId: 1,
        name: "Alice",
        epics: [
          {
            key: "E-1",
            label: "Cart",
            tasks: [
              {
                issueKey: "AF-1",
                summary: "A",
                status: "In Progress",
                workflow: "in_progress",
                points: 1,
                start: "2026-02-24",
                end: "2026-02-25",
                inferred: false,
                resolvedDate: null,
                updatedDate: "2026-02-25",
                projectKey: "AF",
              },
            ],
          },
        ],
      },
      {
        userId: 2,
        name: "Bob",
        epics: [
          {
            key: "E-1",
            label: "Cart",
            tasks: [
              {
                issueKey: "AF-2",
                summary: "B",
                status: "In Progress",
                workflow: "in_progress",
                points: 2,
                start: "2026-02-20",
                end: "2026-02-22",
                inferred: false,
                resolvedDate: null,
                updatedDate: "2026-02-22",
                projectKey: "AF",
              },
            ],
          },
          {
            key: NO_EPIC_KEY,
            label: NO_EPIC_LABEL,
            tasks: [
              {
                issueKey: "AF-3",
                summary: "C",
                status: "To Do",
                workflow: "backlog",
                points: 1,
                start: null,
                end: null,
                inferred: false,
                resolvedDate: null,
                updatedDate: "2026-02-21",
                projectKey: "CHECK",
              },
            ],
          },
        ],
      },
    ];
    const epics = pivotPeopleToEpics(people);
    expect(epics.map((e) => e.key)).toEqual(["E-1", NO_EPIC_KEY]);
    expect(epics[0].people.map((p) => p.name)).toEqual(["Alice", "Bob"]);
    expect(epics[0].people.flatMap((p) => p.tasks.map((t) => t.issueKey))).toEqual(["AF-1", "AF-2"]);
    expect(countEpicGroupTasks(epics)).toBe(3);
  });
});

function task(over: Partial<ScheduleTask> & Pick<ScheduleTask, "issueKey">): ScheduleTask {
  return {
    summary: null,
    status: "In Progress",
    workflow: "in_progress",
    points: 1,
    start: "2026-02-24",
    end: "2026-02-25",
    inferred: false,
    resolvedDate: null,
    updatedDate: "2026-02-25",
    projectKey: "AF",
    ...over,
  };
}

describe("pivotPeopleToSquads", () => {
  const people: SchedulePerson[] = [
    { userId: 1, name: "Alice", epics: [{ key: "E-1", label: "Cart", tasks: [task({ issueKey: "AF-1" })] }] },
    { userId: 2, name: "Bob", epics: [{ key: "E-1", label: "Cart", tasks: [task({ issueKey: "AF-2" })] }] },
    { userId: 3, name: "Cara", epics: [{ key: "E-2", label: "Search", tasks: [task({ issueKey: "AF-3" })] }] },
  ];
  const squadByUserId = new Map([[1, "Checkout"], [2, "Checkout"], [3, "Discovery"]]);

  it("groups people by squad, then epic → person → task underneath", () => {
    const groups = pivotPeopleToSquads(people, squadByUserId);
    expect(groups.map((g) => g.label)).toEqual(["Checkout", "Discovery"]);
    const checkout = groups[0];
    expect(checkout.epics.map((e) => e.key)).toEqual(["E-1"]);
    expect(checkout.epics[0].people.map((p) => p.name)).toEqual(["Alice", "Bob"]);
    expect(countGroupTasks(groups)).toBe(3);
  });

  it("buckets people with no squad under No squad, sorted last", () => {
    const groups = pivotPeopleToSquads(people, new Map([[1, "Checkout"]]));
    expect(groups.map((g) => g.key)).toEqual(["Checkout", NO_SQUAD_KEY]);
    expect(groups.at(-1)?.label).toBe(NO_SQUAD_LABEL);
    expect(groups.at(-1)?.epics.flatMap((e) => e.people.map((p) => p.name)).sort()).toEqual(["Bob", "Cara"]);
  });
});

describe("pivotPeopleToProjects", () => {
  it("groups tasks by project, letting one epic appear under more than one project", () => {
    const people: SchedulePerson[] = [
      {
        userId: 1,
        name: "Alice",
        epics: [
          {
            key: "E-1",
            label: "Cart",
            tasks: [
              task({ issueKey: "AF-1", projectKey: "AF" }),
              task({ issueKey: "CK-1", projectKey: "CHECK" }),
            ],
          },
        ],
      },
    ];
    const groups = pivotPeopleToProjects(people);
    expect(groups.map((g) => g.key)).toEqual(["AF", "CHECK"]);
    expect(groups[0].epics[0].people[0].tasks.map((t) => t.issueKey)).toEqual(["AF-1"]);
    expect(groups[1].epics[0].people[0].tasks.map((t) => t.issueKey)).toEqual(["CK-1"]);
    expect(countGroupTasks(groups)).toBe(2);
  });

  it("buckets tasks with no project key under No project, sorted last", () => {
    const people: SchedulePerson[] = [
      {
        userId: 1,
        name: "Alice",
        epics: [{ key: "E-1", label: "Cart", tasks: [task({ issueKey: "AF-1", projectKey: null })] }],
      },
    ];
    const groups = pivotPeopleToProjects(people);
    expect(groups.map((g) => g.key)).toEqual([NO_PROJECT_KEY]);
    expect(groups[0].label).toBe(NO_PROJECT_LABEL);
  });
});

describe("weekdayHolidaysOnTrack", () => {
  const weeks = enumerateScheduleWeeks("2026-08-17", "2026-08-21");

  it("keeps weekday holidays that fall on the week track", () => {
    expect(weekdayHolidaysOnTrack(["2026-08-17", "2026-08-18"], weeks)).toEqual([
      "2026-08-17",
      "2026-08-18",
    ]);
  });

  it("drops weekend holidays and dates outside the weeks", () => {
    expect(weekdayHolidaysOnTrack(["2026-08-16", "2026-08-22", "2026-07-01"], weeks)).toEqual([]);
  });
});

describe("leaveBarsForGantt", () => {
  const days = [
    { jiraUserId: 1, onDate: "2026-08-17", reason: "annual" },
    { jiraUserId: 1, onDate: "2026-08-18", reason: "annual" },
    { jiraUserId: 1, onDate: "2026-08-19", reason: "sick" },
    { jiraUserId: 2, onDate: "2026-08-17", reason: "sick" },
  ];

  it("groups consecutive same-reason days and clips to the range", () => {
    expect(leaveBarsForGantt(days, "2026-08-17", "2026-08-21")).toEqual([
      {
        userId: 1,
        bars: [
          { kind: "annual", start: "2026-08-17", end: "2026-08-18" },
          { kind: "sick", start: "2026-08-19", end: "2026-08-19" },
        ],
      },
      {
        userId: 2,
        bars: [{ kind: "sick", start: "2026-08-17", end: "2026-08-17" }],
      },
    ]);
  });

  it("omits people whose leave is entirely outside the range", () => {
    expect(
      leaveBarsForGantt(
        [{ jiraUserId: 1, onDate: "2026-07-01", reason: "annual" }],
        "2026-08-17",
        "2026-08-21"
      )
    ).toEqual([]);
  });
});
