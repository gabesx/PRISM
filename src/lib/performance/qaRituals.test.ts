import { describe, expect, it } from "vitest";
import { SETTING_DEFAULTS } from "@/lib/settings";
import { testCfg, testIssue } from "./test-fixtures";
import {
  buildQaRituals,
  DEFAULT_QA_RITUAL_MATCHES,
  detailBar,
  MATCH_SETTING_KEYS,
  matchRitualDetail,
  ritualDetailForIssue,
  qualityKind,
  ritualMatchesFromSettings,
  ritualOpenGroups,
  issueProjectKeys,
  paginateEpics,
  pickDefaultRitualProject,
  ritualOverlayKeys,
  ritualParentEpicKeys,
  ritualProjectKeys,
  ritualTicketsForBar,
  stageFillRatio,
  stageSharePercent,
  ticketSharePercent,
  applyInProgressOverlay,
  sumInProgress,
  hiddenRitualProjectsFromSettings,
  visibleProjectTabs,
  HIDDEN_PROJECTS_SETTING_KEY,
  rollUpRitualStages,
  rollUpRitualMix,
  epicDatesForEpic,
  epicDatesFromIssue,
  filterRitualEpics,
  isDoneRitualEpic,
  mixAssigneeBucket,
  isEpicIssueType,
  mixCellsFromParts,
  MIX_ORDER,
  type RitualEpic,
  type RitualTicket,
  type RitualTicketFull,
  toWireEpics,
} from "./qaRituals";
import { NO_EPIC_KEY } from "./workloadSchedule";

describe("matchRitualDetail", () => {
  const m = DEFAULT_QA_RITUAL_MATCHES;

  it("matches case-insensitively by substring", () => {
    expect(matchRitualDetail("WIP: TEST DATA PREPARATION for AF-1", m)).toBe("prep");
    expect(matchRitualDetail("[test execution][positive scenario] login", m)).toBe("exec_positive");
    expect(matchRitualDetail("Test data prep for checkout", m)).toBe("prep");
    expect(matchRitualDetail("Preparation Test Data for AF-1", m)).toBe("prep");
    expect(matchRitualDetail("Test document creation for module X", m)).toBe("scenario");
    expect(matchRitualDetail("[TE] Create Test Doc Implement HYBRID RESTLET", m)).toBe("scenario");
    expect(matchRitualDetail("[Review] Result Test Doc QA", m)).toBe("review");
    expect(matchRitualDetail("Test Doc QA for release 42", m)).toBe("review");
    expect(matchRitualDetail("Sign Off epic AF-1", m)).toBe("review");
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

  it("falls back to Test Execution issue type when the title has no flavor tag", () => {
    expect(ritualDetailForIssue("[TE] E2E Workato Sync Price FIFO - PO TO", "Test Execution", m)).toBe(
      "exec_other"
    );
    expect(ritualDetailForIssue("[Test Execution][Positive Scenario] login", "Test Execution", m)).toBe(
      "exec_positive"
    );
    expect(ritualDetailForIssue("[TE] Sanity on prod", "Task", m)).toBeNull();
    expect(ritualDetailForIssue("UAT - checkout flow", "Task", m)).toBe("exec_other");
    expect(ritualDetailForIssue("[UAT] Regression on staging", "Task", m)).toBe("exec_other");
    expect(ritualDetailForIssue("Pre-Live Testing for release 42", "Task", m)).toBe("exec_other");
  });

  it("still applies built-in aliases when the configured pattern is blank", () => {
    expect(matchRitualDetail("Test data prep for AF-1", { ...m, prep: "" })).toBe("prep");
    expect(matchRitualDetail("Implement checkout API", { ...m, prep: "" })).toBeNull();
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

describe("visibleProjectTabs", () => {
  const all = ["CSE", "FIN", "GROWPAY", "OD", "OPK", "OPUS"];

  it("hides only the configured project keys", () => {
    expect(visibleProjectTabs(all, ["OPK", "GROWPAY"])).toEqual(["CSE", "FIN", "OD", "OPUS"]);
  });

  it("treats empty hidden list as show every tab", () => {
    expect(visibleProjectTabs(all, [])).toEqual(all);
    expect(hiddenRitualProjectsFromSettings({})).toEqual([]);
    expect(SETTING_DEFAULTS[HIDDEN_PROJECTS_SETTING_KEY]).toEqual([]);
  });
});

const EMPTY_EPIC_DATES = {
  actual_start_date: null,
  due_date: null,
  end_date: null,
} as const;

describe("epicDatesFromIssue", () => {
  it("maps actual start, due, and end from the epic issue", () => {
    expect(
      epicDatesFromIssue(
        testIssue({
          actualStart: "2026-06-01T00:00:00Z",
          actualEnd: "2026-08-15T00:00:00Z",
          dueDate: "2026-08-31",
          resolutionDate: "2026-08-20",
        })
      )
    ).toEqual({
      actual_start_date: "2026-06-01",
      due_date: "2026-08-31",
      end_date: "2026-08-15",
    });
  });

  it("falls back to resolution date when actual end is missing", () => {
    expect(
      epicDatesFromIssue(
        testIssue({
          actualStart: null,
          actualEnd: null,
          dueDate: null,
          resolutionDate: "2026-08-20",
        })
      )
    ).toEqual({
      actual_start_date: null,
      due_date: null,
      end_date: "2026-08-20",
    });
  });

  it("ignores non-string due dates from legacy cache rows", () => {
    expect(
      epicDatesFromIssue({
        ...testIssue(),
        dueDate: false as unknown as string,
      }).due_date
    ).toBeNull();
  });
});

describe("ritualParentEpicKeys", () => {
  it("collects unique parent epic keys from ritual tickets", () => {
    expect(
      ritualParentEpicKeys([
        testIssue({ parentKey: "OD-2363", parentType: "Epic" }),
        testIssue({ parentKey: "OD-2363", parentType: "Epic" }),
        testIssue({ parentKey: "OD-9", parentType: "Epic" }),
        testIssue({ parentKey: "OD-2363", parentType: "Story" }),
      ])
    ).toEqual(["OD-2363", "OD-9"]);
  });
});

describe("epicDatesForEpic", () => {
  it("uses loaded epic snapshots and falls back to child ticket spans", () => {
    const child = testIssue({
      createdDate: "2026-07-05",
      resolutionDate: "2026-07-20",
    });
    const classified = {
      issue: child,
      clipStart: "2026-07-05",
      clipEnd: "2026-07-20",
      calendar_seconds: 1,
      calendar_label: "1d",
      in_progress_seconds: null,
      in_progress_label: null,
      quality: null,
      detail: "prep" as const,
      mixKind: null,
    };
    expect(
      epicDatesForEpic(
        undefined,
        {
          actualStart: "2026-06-01T00:00:00Z",
          actualEnd: null,
          dueDate: null,
          resolutionDate: null,
          createdDate: "2026-06-01",
        },
        [classified]
      )
    ).toEqual({
      actual_start_date: "2026-06-01",
      due_date: null,
      end_date: "2026-07-20",
    });
  });
});

describe("rollUpRitualStages", () => {
  it("sums in-progress per stage across every epic in the project", () => {
    const empty = {
      pipeline_seconds: null,
      pipeline_label: null,
      in_progress_sum_seconds: null,
      in_progress_sum_label: null,
    };
    const epic = (ritual: RitualTicketFull[]): RitualEpic => ({
      id: ritual[0]?.issueKey ?? "x",
      key: "E",
      label: "E",
      projectKey: "OPUS",
      ...EMPTY_EPIC_DATES,
      stages: [
        { bar: "prep", ...empty },
        { bar: "scenario", ...empty },
        { bar: "testing", ...empty },
        { bar: "review", ...empty },
      ],
      bug_count: 0,
      defect_count: 0,
      ritual,
      quality: [],
      mix: [],
      other: [],
    });
    const rolled = rollUpRitualStages([
      epic([
        { ...stubTicket("prep", "A-1"), in_progress_seconds: 3600, in_progress_label: "1h" },
        { ...stubTicket("exec_positive", "A-2"), in_progress_seconds: 7200, in_progress_label: "2h" },
      ]),
      epic([{ ...stubTicket("prep", "B-1"), in_progress_seconds: 1800, in_progress_label: "30m" }]),
    ]);
    const prep = rolled.find((s) => s.bar === "prep");
    const testing = rolled.find((s) => s.bar === "testing");
    expect(prep?.in_progress_sum_seconds).toBe(5400);
    expect(prep?.in_progress_sum_label).toBe("1.5h");
    expect(testing?.in_progress_sum_seconds).toBe(7200);
    expect(stageSharePercent(prep?.in_progress_sum_seconds ?? 0, 5400 + 7200)).toBe(43);
  });
});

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
      ...EMPTY_EPIC_DATES,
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

function stubTicket(detail: RitualTicket["detail"], issueKey: string): RitualTicketFull {
  return {
    issueKey,
    summary: issueKey,
    status: "In Progress",
    done: false,
    assigneeName: null,
    detail,
    calendar_seconds: 86400,
    calendar_label: "1d",
    in_progress_seconds: null,
    in_progress_label: null,
  };
}

describe("ritualOpenGroups", () => {
  it("wraps execution flavors under Testing and omits empty flavors", () => {
    const groups = ritualOpenGroups([
      stubTicket("review", "AF-R"),
      stubTicket("exec_exploratory", "AF-E"),
      stubTicket("prep", "AF-P"),
      stubTicket("exec_positive", "AF-POS"),
    ]);
    expect(groups.map((g) => g.heading)).toEqual([
      "Test data preparation",
      "Testing",
      "Review · test doc QA",
    ]);
    const testing = groups.find((g) => g.kind === "testing");
    expect(testing?.kind).toBe("testing");
    if (testing?.kind !== "testing") return;
    expect(testing.flavors.map((f) => f.label)).toEqual(["Positive", "Exploratory"]);
    expect(testing.flavors.map((f) => f.tickets.map((t) => t.issueKey))).toEqual([
      ["AF-POS"],
      ["AF-E"],
    ]);
  });

  it("lists unflavored type-based executions under Other", () => {
    const groups = ritualOpenGroups([stubTicket("exec_other", "FIN-269")]);
    const testing = groups.find((g) => g.kind === "testing");
    expect(testing?.kind).toBe("testing");
    if (testing?.kind !== "testing") return;
    expect(testing.flavors.map((f) => f.label)).toEqual(["Other"]);
  });
});

it("issueProjectKeys lists distinct Jira projects", () => {
  expect(
    issueProjectKeys([
      testIssue({ projectKey: "OPS" }),
      testIssue({ projectKey: "FIN" }),
      testIssue({ projectKey: "OPS" }),
      testIssue({ projectKey: "  " }),
      testIssue({ projectKey: null }),
    ])
  ).toEqual(["FIN", "OPS"]);
});

it("stageFillRatio is 0 for empty and 1 for the longest stage", () => {
  expect(stageFillRatio(null, 100)).toBe(0);
  expect(stageFillRatio(50, 100)).toBe(0.5);
  expect(stageFillRatio(100, 100)).toBe(1);
});

it("stageSharePercent is a 0–100 share of the epic total", () => {
  expect(stageSharePercent(null, 100)).toBe(0);
  expect(stageSharePercent(25, 100)).toBe(25);
  expect(stageSharePercent(1, 0)).toBe(0);
});

it("ticketSharePercent is a 0–100 share of ticket count", () => {
  expect(ticketSharePercent(0, 10)).toBe(0);
  expect(ticketSharePercent(3, 10)).toBe(30);
  expect(ticketSharePercent(1, 0)).toBe(0);
});

it("paginateEpics slices the full list", () => {
  const items = [1, 2, 3, 4, 5];
  expect(paginateEpics(items, 1, 2)).toEqual([1, 2]);
  expect(paginateEpics(items, 3, 2)).toEqual([5]);
  expect(paginateEpics(items, 9, 2)).toEqual([]);
});

it("ritualOverlayKeys lists tickets on the given epics only", () => {
  const ticket = (issueKey: string) => ({
    issueKey,
    summary: "",
    status: "To Do",
    done: false,
    assigneeName: null,
    detail: "prep" as const,
    calendar_seconds: 0,
    calendar_label: "1d",
    in_progress_seconds: null,
    in_progress_label: null,
  });
  const epic = {
    ritual: [ticket("A-1")],
    quality: [{ ...ticket("A-2"), kind: "bug" as const }],
    other: [{ ...ticket("A-3"), mix: "development" as const }],
  };
  expect(ritualOverlayKeys([epic])).toEqual(["A-1", "A-2", "A-3"]);
  expect(ritualOverlayKeys([])).toEqual([]);
});

describe("pickDefaultRitualProject", () => {
  const tabs = ["CSE", "FIN"];

  it("honors an explicit URL project", () => {
    expect(pickDefaultRitualProject({ tabProjects: tabs, urlProject: "fin", lastProject: "CSE" })).toBe("FIN");
    expect(pickDefaultRitualProject({ tabProjects: tabs, urlProject: "all", lastProject: "FIN" })).toBe("all");
  });

  it("uses last visible project when the URL omitted project", () => {
    expect(pickDefaultRitualProject({ tabProjects: tabs, urlProject: null, lastProject: "FIN" })).toBe("FIN");
    expect(pickDefaultRitualProject({ tabProjects: tabs, urlProject: null, lastProject: "OD" })).toBe("CSE");
    expect(pickDefaultRitualProject({ tabProjects: tabs, urlProject: null, lastProject: null })).toBe("CSE");
  });
});

it("settings defaults match the ritual substrings", () => {
  for (const id of Object.keys(MATCH_SETTING_KEYS) as (keyof typeof MATCH_SETTING_KEYS)[]) {
    expect(SETTING_DEFAULTS[MATCH_SETTING_KEYS[id]]).toBe(DEFAULT_QA_RITUAL_MATCHES[id]);
  }
});

const range = { rangeStart: "2026-07-01", rangeEnd: "2026-07-31" };
const emptyLock: { squad: string | null; project: string | null } = { squad: null, project: null };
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

function build(issues: ReturnType<typeof testIssue>[], over: Partial<typeof baseArgs> = {}) {
  return buildQaRituals({ ...baseArgs, ...over, issues });
}

describe("buildQaRituals", () => {
  it("attaches epic start, due, and end dates from the epic issue row", () => {
    const epics = build([
      testIssue({
        issueKey: "OD-2363",
        summary: "Checkout epic",
        typeName: "Epic",
        actualStart: "2026-06-01T00:00:00Z",
        actualEnd: "2026-08-15T00:00:00Z",
        dueDate: "2026-08-31",
        createdDate: "2026-06-01",
      }),
      testIssue({
        issueKey: "OD-100",
        summary: "Test data preparation",
        typeName: "Task",
        parentKey: "OD-2363",
        parentSummary: "Checkout epic",
        parentType: "Epic",
        createdDate: "2026-07-01",
      }),
    ]);
    expect(epics[0].key).toBe("OD-2363");
    expect(epics[0].actual_start_date).toBe("2026-06-01");
    expect(epics[0].due_date).toBe("2026-08-31");
    expect(epics[0].end_date).toBe("2026-08-15");
  });

  it("falls back to child ticket dates when the epic row is outside the date window", () => {
    const epics = build([
      testIssue({
        issueKey: "OD-100",
        summary: "Test data preparation",
        typeName: "Task",
        parentKey: "OD-2363",
        parentSummary: "Checkout epic",
        parentType: "Epic",
        createdDate: "2026-07-05",
        resolutionDate: "2026-07-25",
      }),
    ]);
    expect(epics[0].actual_start_date).toBe("2026-07-05");
    expect(epics[0].end_date).toBe("2026-07-25");
  });

  it("puts Test Execution type tickets on the testing bar even without a flavor title", () => {
    const epics = build([
      testIssue({
        issueKey: "FIN-269",
        summary: "[TE] E2E Workato Sync Price FIFO - PO TO",
        typeName: "Test Execution",
        statusName: "Done",
        createdDate: "2026-01-12",
        resolutionDate: null,
        parentKey: "FIN-165",
        parentSummary: "[Pacioli] Sync Price Migration",
        parentType: "Epic",
      }),
    ]);
    expect(epics[0].ritual.map((t) => t.issueKey)).toEqual(["FIN-269"]);
    expect(epics[0].ritual[0].detail).toBe("exec_other");
    expect(epics[0].stages.find((s) => s.bar === "testing")?.pipeline_seconds).not.toBeNull();
  });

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

  it("sorts ritual tickets by detail then issueKey", () => {
    const epics = build([
      testIssue({
        issueKey: "AF-2",
        summary: "Test data preparation z",
        createdDate: "2026-07-01",
        resolutionDate: "2026-07-02",
        parentKey: "E-1",
        parentSummary: "Cart",
        parentType: "Epic",
      }),
      testIssue({
        issueKey: "AF-1",
        summary: "Test data preparation a",
        createdDate: "2026-07-01",
        resolutionDate: "2026-07-02",
        parentKey: "E-1",
        parentSummary: "Cart",
        parentType: "Epic",
      }),
      testIssue({
        issueKey: "AF-3",
        summary: "[Review] Result Test Doc QA",
        createdDate: "2026-07-01",
        resolutionDate: "2026-07-02",
        parentKey: "E-1",
        parentSummary: "Cart",
        parentType: "Epic",
      }),
    ]);
    expect(epics[0].ritual.map((t) => t.issueKey)).toEqual(["AF-1", "AF-2", "AF-3"]);
  });

  it("sorts more pipeline time first and keeps No epic last", () => {
    const epics = build([
      testIssue({
        issueKey: "AF-1",
        summary: "Test data preparation",
        createdDate: "2026-07-01",
        resolutionDate: "2026-07-02",
        inProgressSeconds: 20 * 3600,
        parentKey: null,
        parentType: null,
      }),
      testIssue({
        issueKey: "AF-2",
        summary: "Test data preparation",
        createdDate: "2026-07-01",
        resolutionDate: "2026-07-10",
        inProgressSeconds: 3600,
        parentKey: "E-1",
        parentSummary: "Cart",
        parentType: "Epic",
      }),
      testIssue({
        issueKey: "AF-3",
        summary: "Test data preparation",
        createdDate: "2026-07-01",
        resolutionDate: "2026-07-02",
        inProgressSeconds: 8 * 3600,
        parentKey: "E-2",
        parentSummary: "Pay",
        parentType: "Epic",
      }),
    ]);
    // E-1's ticket spans 10 days (pipeline), E-2's spans 2 days, even though
    // E-2 has more in-progress hours — sort key is pipeline seconds, not in-progress.
    expect(epics.map((e) => e.key)).toEqual(["E-1", "E-2", NO_EPIC_KEY]);
  });

  it("tags each epic with its project and splits No epic by project", () => {
    const epics = build([
      testIssue({
        issueKey: "OD-1",
        projectKey: "OD",
        summary: "Test data preparation",
        createdDate: "2026-07-01",
        resolutionDate: "2026-07-02",
        parentKey: "OD-9",
        parentSummary: "TMS",
        parentType: "Epic",
      }),
      testIssue({
        issueKey: "AF-1",
        projectKey: "AF",
        summary: "Test data preparation",
        createdDate: "2026-07-01",
        resolutionDate: "2026-07-02",
        parentKey: null,
        parentType: null,
      }),
      testIssue({
        issueKey: "OD-2",
        projectKey: "OD",
        summary: "Test data preparation",
        createdDate: "2026-07-01",
        resolutionDate: "2026-07-02",
        parentKey: null,
        parentType: null,
      }),
    ]);
    expect(epics.find((e) => e.key === "OD-9")?.projectKey).toBe("OD");
    const noEpic = epics.filter((e) => e.key === NO_EPIC_KEY);
    expect(noEpic.map((e) => e.projectKey).sort()).toEqual(["AF", "OD"]);
    expect(ritualProjectKeys(epics)).toEqual(["AF", "OD"]);
  });

  it("lists tickets for one stage bar", () => {
    const tickets = [
      stubTicket("prep", "AF-P"),
      stubTicket("exec_positive", "AF-POS"),
      stubTicket("exec_negative", "AF-NEG"),
      stubTicket("review", "AF-R"),
    ];
    expect(ritualTicketsForBar(tickets, "testing").map((t) => t.issueKey)).toEqual([
      "AF-POS",
      "AF-NEG",
    ]);
    expect(ritualTicketsForBar(tickets, "prep").map((t) => t.issueKey)).toEqual(["AF-P"]);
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

  describe("visibility: bugs and defects are shown whoever the assignee is", () => {
    const epic = { parentKey: "E-1", parentSummary: "Cart", parentType: "Epic" as const, createdDate: "2026-07-02", resolutionDate: "2026-07-03" };
    const scoped = new Set([1]); // the viewer may only see person 1
    const issues = () => [
      testIssue({ issueKey: "AF-BUG", typeName: "Bug", assigneeId: 2, assigneeName: "Out Of Scope", ...epic }),
      testIssue({ issueKey: "AF-DEF", typeName: "Defect", assigneeId: 2, assigneeName: "Out Of Scope", ...epic }),
      testIssue({ issueKey: "AF-MINE", typeName: "Bug", assigneeId: 1, assigneeName: "Visible Person", ...epic }),
      testIssue({ issueKey: "AF-TASK", summary: "Some task", typeName: "Task", assigneeId: 2, assigneeName: "Out Of Scope", ...epic }),
      testIssue({ issueKey: "AF-TEST", summary: "Test data preparation", typeName: "Task", assigneeId: 2, assigneeName: "Out Of Scope", ...epic }),
    ];

    it("shows an out-of-scope person's bug and defect, but still hides their other work", () => {
      const epics = build(issues(), { visibleIdSet: scoped });
      const quality = epics.flatMap((e) => e.quality);
      expect(quality.map((t) => t.issueKey).sort()).toEqual(["AF-BUG", "AF-DEF", "AF-MINE"]);
      expect(epics.flatMap((e) => [...e.ritual, ...e.other]).map((t) => t.issueKey)).toEqual([]);
    });

    it("withholds the name of an out-of-scope assignee, and keeps an in-scope one", () => {
      const quality = build(issues(), { visibleIdSet: scoped }).flatMap((e) => e.quality);
      const name = (key: string) => quality.find((t) => t.issueKey === key)?.assigneeName;
      expect(name("AF-BUG")).toBeNull();
      expect(name("AF-DEF")).toBeNull();
      expect(name("AF-MINE")).toBe("Visible Person");
    });

    it("counts them on the chip", () => {
      const [e] = build(issues(), { visibleIdSet: scoped });
      expect(e.bug_count).toBe(2);
      expect(e.defect_count).toBe(1);
    });

    it("an unrestricted viewer sees names as before", () => {
      const quality = build(issues(), { visibleIdSet: null }).flatMap((e) => e.quality);
      expect(quality.find((t) => t.issueKey === "AF-BUG")?.assigneeName).toBe("Out Of Scope");
    });

    it("an explicit squad filter still applies to bugs (it is the viewer's own choice)", () => {
      const epics = build(issues(), { visibleIdSet: scoped, lock: { squad: "Checkout", project: null } });
      expect(epics.flatMap((e) => e.quality).map((t) => t.issueKey)).toEqual(["AF-MINE"]);
    });
  });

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

  it("classifies Preparation Test Data and Test Doc QA TE tasks as ritual, not unmatched TE", () => {
    const epics = build(
      [
        testIssue({
          issueKey: "FIN-900",
          summary: "Preparation Test Data for checkout",
          typeName: "Task",
          assigneeId: 1,
          ...parent,
        }),
        testIssue({
          issueKey: "FIN-901",
          summary: "Test Doc QA for OPUS release",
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
    expect(epics[0].ritual).toHaveLength(2);
    expect(epics[0].ritual.find((t) => t.issueKey === "FIN-900")?.detail).toBe("prep");
    expect(epics[0].other).toEqual([]);
    expect(epics[0].mix.find((c) => c.id === "unmatched_te")?.ticket_count).toBe(0);
    expect(epics[0].mix.find((c) => c.id === "ritual")?.ticket_count).toBe(2);
    expect(epics[0].ritual.find((t) => t.issueKey === "FIN-901")?.detail).toBe("review");
  });

  it("classifies Create Test Doc TE tasks as scenario ritual, not unmatched TE", () => {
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
    expect(epics[0].ritual[0]).toMatchObject({
      issueKey: "FIN-897",
      detail: "scenario",
    });
    expect(epics[0].other).toEqual([]);
    expect(epics[0].mix.find((c) => c.id === "ritual")?.ticket_count).toBe(1);
    expect(epics[0].mix.find((c) => c.id === "unmatched_te")?.ticket_count).toBe(0);
  });

  it("puts a TE task that is not a ritual title in unmatched_te", () => {
    const epics = build(
      [
        testIssue({
          issueKey: "FIN-899",
          summary: "[TE] Ad-hoc sanity check on staging",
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
});

describe("applyInProgressOverlay", () => {
  it("replaces missing stored duration with changelog seconds, not calendar days", () => {
    const rows = [
      {
        issueKey: "OPUS-1471",
        in_progress_seconds: null as number | null,
        in_progress_label: null as string | null,
        calendar_label: "63d",
      },
    ];
    const next = applyInProgressOverlay(rows, { "OPUS-1471": 51 * 60 });
    expect(next[0].in_progress_seconds).toBe(51 * 60);
    expect(next[0].in_progress_label).toBe("51m");
    expect(sumInProgress(next)).toEqual({ seconds: 51 * 60, label: "51m" });
  });
});

describe("filterRitualEpics", () => {
  const parent = { parentKey: "E-1", parentSummary: "Cart", parentType: "Epic" as const };

  it("is done only when every ritual and quality ticket is Jira Done", () => {
    const done = build([
      testIssue({
        issueKey: "AF-1",
        summary: "Test data preparation",
        statusName: "Done",
        createdDate: "2026-07-01",
        resolutionDate: "2026-07-02",
        ...parent,
      }),
    ]);
    const open = build([
      testIssue({
        issueKey: "AF-2",
        summary: "Test data preparation",
        statusName: "In Progress",
        createdDate: "2026-07-01",
        resolutionDate: null,
        ...parent,
      }),
    ]);
    const mixed = build([
      testIssue({
        issueKey: "AF-3",
        summary: "Test data preparation",
        statusName: "Done",
        createdDate: "2026-07-01",
        resolutionDate: "2026-07-02",
        parentKey: "E-2",
        parentSummary: "Pay",
        parentType: "Epic",
      }),
      testIssue({
        issueKey: "AF-4",
        summary: "Login bug",
        typeName: "Bug",
        statusName: "In Progress",
        createdDate: "2026-07-01",
        resolutionDate: null,
        parentKey: "E-2",
        parentSummary: "Pay",
        parentType: "Epic",
      }),
    ]);
    expect(isDoneRitualEpic(done[0])).toBe(true);
    expect(isDoneRitualEpic(open[0])).toBe(false);
    expect(isDoneRitualEpic(mixed[0])).toBe(false);
  });

  it("leaves the list unchanged until done-only is on", () => {
    const epics = build([
      testIssue({
        issueKey: "AF-1",
        summary: "Test data preparation",
        statusName: "Done",
        createdDate: "2026-07-01",
        resolutionDate: "2026-07-02",
        parentKey: "E-1",
        parentSummary: "Cart",
        parentType: "Epic",
      }),
      testIssue({
        issueKey: "AF-2",
        summary: "Test data preparation",
        statusName: "In Progress",
        createdDate: "2026-07-01",
        resolutionDate: null,
        parentKey: "E-2",
        parentSummary: "Pay",
        parentType: "Epic",
      }),
    ]);
    expect(filterRitualEpics(epics, false).map((e) => e.key)).toEqual(["E-2", "E-1"]);
    expect(filterRitualEpics(epics, true).map((e) => e.key)).toEqual(["E-1"]);
  });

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
});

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

describe("toWireEpics (the /api/qa/rituals response shape)", () => {
  const SERVER_ONLY = ["calendar_seconds", "calendar_label", "in_progress_label"];
  const epicIssue = { parentKey: "E-1", parentSummary: "Cart", parentType: "Epic" };

  /** One epic holding at least one ticket of every kind: ritual, quality (bug + defect) and other (development). */
  function mixedEpics() {
    const epics = build([
      testIssue({ issueKey: "AF-1", summary: "Test data preparation", createdDate: "2026-07-01", resolutionDate: "2026-07-03", statusName: "Done", statusCategory: "done", ...epicIssue }),
      testIssue({ issueKey: "AF-2", summary: "Scenario writing", createdDate: "2026-07-02", ...epicIssue }),
      testIssue({ issueKey: "AF-3", typeName: "Bug", summary: "Cart total wrong", createdDate: "2026-07-03", ...epicIssue }),
      testIssue({ issueKey: "AF-4", typeName: "Defect", summary: "Checkout crash", createdDate: "2026-07-04", ...epicIssue }),
      testIssue({ issueKey: "AF-5", typeName: "Story", summary: "Build the cart page", createdDate: "2026-07-05", ...epicIssue }),
    ]);
    // The fixture must really cover all three arrays, or the assertions below would pass vacuously.
    expect(epics).toHaveLength(1);
    expect(epics[0].ritual.length).toBeGreaterThan(0);
    expect(epics[0].quality.length).toBeGreaterThan(0);
    expect(epics[0].other.length).toBeGreaterThan(0);
    return epics;
  }

  const tickets = (e: ReturnType<typeof toWireEpics>[number]) => [...e.ritual, ...e.quality, ...e.other];

  it("builds the server-only fields (so the trim has something to remove)", () => {
    const [full] = mixedEpics();
    for (const t of [...full.ritual, ...full.quality, ...full.other]) for (const f of SERVER_ONLY) expect(t).toHaveProperty(f);
  });

  it("removes exactly the three server-only fields from every ticket, and nothing else", () => {
    const [full] = mixedEpics();
    const [wire] = toWireEpics([full]);
    const keys = (o: object) => Object.keys(o).sort();
    for (const t of tickets(wire)) for (const f of SERVER_ONLY) expect(t).not.toHaveProperty(f);
    expect(keys(wire.ritual[0])).toEqual(["assigneeName", "detail", "done", "in_progress_seconds", "issueKey", "status", "summary"]);
    expect(keys(wire.quality[0])).toEqual(["assigneeName", "done", "in_progress_seconds", "issueKey", "kind", "status", "summary"]);
    expect(keys(wire.other[0])).toEqual(["assigneeName", "done", "in_progress_seconds", "issueKey", "mix", "status", "summary"]);
  });

  it("keeps `done`: isDoneRitualEpic (the done-only filter) reads it in the browser", () => {
    const [wire] = toWireEpics(mixedEpics());
    expect(tickets(wire).every((t) => typeof (t as { done?: unknown }).done === "boolean")).toBe(true);
    expect(wire.ritual.some((t) => t.done)).toBe(true); // AF-1 is Done
  });

  it("passes every non-ticket epic field through untouched and preserves ticket order and values", () => {
    const [full] = mixedEpics();
    const [wire] = toWireEpics([full]);
    const strip = ({ ritual, quality, other, ...rest }: typeof full) => (void ritual, void quality, void other, rest);
    expect(strip(wire as typeof full)).toEqual(strip(full));
    const project = (ts: Array<Record<string, unknown>>) => ts.map((t) => Object.fromEntries(Object.entries(t).filter(([k]) => !SERVER_ONLY.includes(k))));
    expect(wire.ritual).toEqual(project(full.ritual));
    expect(wire.quality).toEqual(project(full.quality));
    expect(wire.other).toEqual(project(full.other));
  });

  it("does not mutate its input", () => {
    const epics = mixedEpics();
    const before = JSON.stringify(epics);
    toWireEpics(epics);
    expect(JSON.stringify(epics)).toBe(before);
  });

  it("makes the serialised response smaller", () => {
    const epics = mixedEpics();
    expect(JSON.stringify(toWireEpics(epics)).length).toBeLessThan(JSON.stringify(epics).length * 0.85);
  });

  it("is behaviour-preserving: every function the page runs returns the same result for full and trimmed epics", () => {
    const full = mixedEpics();
    const wire = toWireEpics(full);
    expect(isDoneRitualEpic(wire[0])).toBe(isDoneRitualEpic(full[0]));
    expect(filterRitualEpics(wire, true)).toHaveLength(filterRitualEpics(full, true).length);
    expect(filterRitualEpics(wire, false)).toHaveLength(full.length);
    expect(ritualOverlayKeys(wire)).toEqual(ritualOverlayKeys(full));
    expect(rollUpRitualStages(wire)).toEqual(rollUpRitualStages(full));
    expect(rollUpRitualMix(wire)).toEqual(rollUpRitualMix(full));
    expect(ritualProjectKeys(wire)).toEqual(ritualProjectKeys(full));
    expect(sumInProgress(wire[0].ritual)).toEqual(sumInProgress(full[0].ritual));
    expect(ritualOpenGroups(wire[0].ritual).map((g) => g.heading)).toEqual(ritualOpenGroups(full[0].ritual).map((g) => g.heading));
    for (const bar of ["prep", "scenario", "testing", "review"] as const) {
      expect(ritualTicketsForBar(wire[0].ritual, bar).map((t) => t.issueKey)).toEqual(ritualTicketsForBar(full[0].ritual, bar).map((t) => t.issueKey));
    }
    // The in-progress overlay is applied to rows that no longer carry in_progress_label; seconds must match, and the page shows only seconds.
    const overlay = { "AF-1": 3600, "AF-2": null };
    const seconds = (rows: Array<{ in_progress_seconds: number | null }>) => rows.map((r) => r.in_progress_seconds);
    expect(seconds(applyInProgressOverlay(wire[0].ritual, overlay))).toEqual(seconds(applyInProgressOverlay(full[0].ritual, overlay)));
  });
});
