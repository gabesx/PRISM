import { describe, expect, it } from "vitest";
import { buildTeamRows } from "@/lib/performance/team";
import { testCfg, testIssue, testJiraUser } from "@/lib/performance/test-fixtures";

// PRD §13.2 — "Fixture issue set reproduces identical total/in_progress/
// completed/backlog task+point numbers, score, kpi_state, velocity,
// carry_over_rate (§6 formulas, §6.4 exclusions, §6.2 attribution incl. QA
// tester credit)."

const cfg = testCfg();

const ALICE = testJiraUser({ id: 1, name: "Alice", role: "Engineer" });
const CARA = testJiraUser({ id: 3, name: "Cara", role: "QA" });

const build = (issues: ReturnType<typeof testIssue>[], users = [ALICE]) =>
  buildTeamRows({
    cfg,
    allIssues: issues,
    jiraUsers: users,
    startDate: "2026-01-05",
    endDate: "2026-01-05",
  });

// Status names that classifyStatus maps via cfg's name patterns.
const done = (over = {}) => testIssue({ statusName: "Done", ...over });
const inProgress = (over = {}) => testIssue({ statusName: "In Progress", ...over });
const todo = (over = {}) => testIssue({ statusName: "To Do", ...over });

describe("buildTeamRows — membership", () => {
  it("omits users with no attributed issues (§3.2)", () => {
    const rows = build([todo({ issueKey: "AF-1", assigneeId: 99 })]);
    expect(rows).toEqual([]);
  });

  it("includes a user as soon as one issue is attributed", () => {
    const rows = build([todo({ issueKey: "AF-1", assigneeId: 1 })]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ user_id: 1, name: "Alice", total_task: 1 });
  });
});

describe("buildTeamRows — §6.2 attribution", () => {
  it("credits an engineer by assignee only, never as tester", () => {
    const rows = build([todo({ issueKey: "AF-1", assigneeId: 99, testerId: 1 })]);
    expect(rows).toEqual([]);
  });

  it("credits QA by assignee OR tester", () => {
    const rows = build(
      [
        todo({ issueKey: "AF-1", assigneeId: 99, testerId: 3 }),
        todo({ issueKey: "AF-2", assigneeId: 3, testerId: null }),
      ],
      [CARA]
    );
    expect(rows[0].total_task).toBe(2);
  });

  it("de-duplicates by issue key when QA is both assignee and tester", () => {
    const rows = build([todo({ issueKey: "AF-1", assigneeId: 3, testerId: 3 })], [CARA]);
    expect(rows[0].total_task).toBe(1);
  });

  it("credits the same issue to both its assignee and its QA tester", () => {
    const rows = build([todo({ issueKey: "AF-1", assigneeId: 1, testerId: 3 })], [ALICE, CARA]);
    expect(rows.map((r) => [r.name, r.total_task])).toEqual([
      ["Alice", 1],
      ["Cara", 1],
    ]);
  });
});

describe("buildTeamRows — task/point buckets", () => {
  const issues = [
    done({ issueKey: "AF-1", assigneeId: 1, storyPoint: 5, estimatedStoryPoint: 5 }),
    inProgress({ issueKey: "AF-2", assigneeId: 1, storyPoint: 3, estimatedStoryPoint: 3 }),
    todo({ issueKey: "AF-3", assigneeId: 1, storyPoint: 2, estimatedStoryPoint: 2 }),
  ];

  it("splits tasks and points across done / in progress / backlog", () => {
    const [row] = build(issues);
    expect(row).toMatchObject({
      total_task: 3,
      total_point: 10,
      completed_task: 1,
      completed_point: 5,
      in_progress_task: 1,
      in_progress_point: 3,
      backlog_task: 1,
      backlog_point: 2,
    });
  });

  it("derives completion rate and kpi state from points, not task counts", () => {
    const [row] = build(issues);
    expect(row.completion_rate).toBe(0.5); // 5 of 10 points
    expect(row.kpi_state).toBe("red"); // 0.5 < yellow threshold 0.7
  });

  it("reports zero rates rather than dividing by zero on a pointless set", () => {
    const [row] = build([todo({ issueKey: "AF-1", assigneeId: 1, storyPoint: 0, estimatedStoryPoint: 0 })]);
    expect(row.completion_rate).toBe(0);
    expect(row.total_point).toBe(0);
  });
});

describe("buildTeamRows — WIP-excluded issue types", () => {
  // testIssue() defaults typeName to "Story" — a natural stand-in for a
  // container-like type that sits "In Progress" while its subtasks move.
  const issues = [
    done({ issueKey: "AF-1", assigneeId: 1, storyPoint: 5, estimatedStoryPoint: 5, typeName: "Task" }),
    inProgress({ issueKey: "AF-2", assigneeId: 1, storyPoint: 3, estimatedStoryPoint: 3, typeName: "Story" }),
    inProgress({ issueKey: "AF-3", assigneeId: 1, storyPoint: 4, estimatedStoryPoint: 4, typeName: "Task" }),
    todo({ issueKey: "AF-4", assigneeId: 1, storyPoint: 2, estimatedStoryPoint: 2, typeName: "Task" }),
  ];
  const buildWith = (cfgOver: Partial<ReturnType<typeof testCfg>>) =>
    buildTeamRows({
      cfg: testCfg(cfgOver),
      allIssues: issues,
      jiraUsers: [ALICE],
      startDate: "2026-01-05",
      endDate: "2026-01-05",
    });

  it("counts every type toward in-progress WIP when nothing is excluded (default)", () => {
    const [row] = buildWith({});
    expect(row.in_progress_task).toBe(2);
    expect(row.in_progress_point).toBe(7);
  });

  it("drops an excluded type from in-progress WIP, case-insensitively", () => {
    const [row] = buildWith({ wipExcludedIssueTypes: ["story"] });
    expect(row.in_progress_task).toBe(1);
    expect(row.in_progress_point).toBe(4);
  });

  it("leaves total/completed/backlog accounting unaffected by the exclusion", () => {
    const included = buildWith({})[0];
    const excluded = buildWith({ wipExcludedIssueTypes: ["Story"] })[0];
    for (const key of ["total_task", "total_point", "completed_task", "completed_point", "backlog_task", "backlog_point"] as const) {
      expect(excluded[key]).toBe(included[key]);
    }
  });
});

describe("buildTeamRows — §6.4 exclusions", () => {
  it("drops excluded issues from throughput", () => {
    const rows = build([
      done({ issueKey: "AF-1", assigneeId: 1, storyPoint: 5, estimatedStoryPoint: 5 }),
      done({ issueKey: "AF-2", assigneeId: 1, storyPoint: 8, estimatedStoryPoint: 8, excluded: true }),
    ]);
    expect(rows[0]).toMatchObject({ total_task: 1, total_point: 5, completed_point: 5 });
  });

  // Excluded issues stay in `allIssues` precisely so quality still counts them.
  it("still counts an excluded bug against quality", () => {
    const rows = build([
      done({ issueKey: "AF-1", assigneeId: 1, storyPoint: 5, estimatedStoryPoint: 5 }),
      testIssue({
        issueKey: "AF-2",
        typeName: "Bug",
        assigneeId: 1,
        reporterName: "Alice",
        excluded: true,
      }),
    ]);
    expect(rows[0].bug_count).toBe(1);
    expect(rows[0].total_task).toBe(1); // excluded, so not throughput
  });
});

describe("buildTeamRows — Quality AC split", () => {
  it("splits defects/bugs by AC label, folding unlabelled into non-AC", () => {
    const rows = build([
      done({ issueKey: "AF-1", assigneeId: 1, storyPoint: 10, estimatedStoryPoint: 10 }),
      testIssue({ issueKey: "D-1", typeName: "Defect", reporterName: "Alice", assigneeId: 1, labels: ["ac-related"] }),
      testIssue({ issueKey: "D-2", typeName: "Defect", reporterName: "Alice", assigneeId: 1, labels: ["non-ac-related"] }),
      testIssue({ issueKey: "D-3", typeName: "Defect", reporterName: "Alice", assigneeId: 1, labels: [] }), // unlabelled
      testIssue({ issueKey: "B-1", typeName: "Bug", reporterName: "Alice", assigneeId: 1, labels: ["ac-related"] }),
    ]);
    expect(rows[0]).toMatchObject({
      defect_count: 3,
      defect_count_ac: 1,
      defect_count_non_ac: 2, // one explicitly non-AC, one unlabelled
      bug_count: 1,
      bug_count_ac: 1,
      bug_count_non_ac: 0,
    });
  });
});

describe("buildTeamRows — §6.9 score", () => {
  const withQuality = (typeName: string, count: number) =>
    Array.from({ length: count }, (_, i) =>
      testIssue({ issueKey: `Q-${typeName}-${i}`, typeName, reporterName: "Alice", assigneeId: 1 })
    );

  it("penalizes a non-QA engineer for defects and double for bugs", () => {
    // completed 10 − defects 1 − 2×bugs 2 = 5
    const rows = build([
      done({ issueKey: "AF-1", assigneeId: 1, storyPoint: 10, estimatedStoryPoint: 10 }),
      ...withQuality("Defect", 1),
      ...withQuality("Bug", 2),
    ]);
    expect(rows[0]).toMatchObject({ completed_point: 10, defect_count: 1, bug_count: 2, score: 5 });
  });

  it("rewards QA for finding defects while still penalizing bugs", () => {
    // completed 10 + defects 1 − 2×bugs 2 = 7
    const rows = build(
      [
        done({ issueKey: "AF-1", assigneeId: 3, storyPoint: 10, estimatedStoryPoint: 10 }),
        testIssue({ issueKey: "Q-D-0", typeName: "Defect", reporterName: "Cara", assigneeId: 3 }),
        testIssue({ issueKey: "Q-B-0", typeName: "Bug", reporterName: "Cara", assigneeId: 3 }),
        testIssue({ issueKey: "Q-B-1", typeName: "Bug", reporterName: "Cara", assigneeId: 3 }),
      ],
      [CARA]
    );
    expect(rows[0]).toMatchObject({ completed_point: 10, defect_count: 1, bug_count: 2, score: 7 });
  });

  it("credits an engineer when they are assignee, even if someone else reported", () => {
    const rows = build([
      done({ issueKey: "AF-1", assigneeId: 1, storyPoint: 10, estimatedStoryPoint: 10 }),
      testIssue({
        issueKey: "Q-1",
        typeName: "Defect",
        reporterName: "Zoe",
        assigneeId: 1,
        assigneeName: "Alice",
      }),
    ]);
    expect(rows[0].defect_count).toBe(1);
    expect(rows[0].score).toBe(9); // 10 − 1 defect
  });

  it("credits an engineer when they own the issue, even if assigned to someone else", () => {
    const rows = build([
      done({ issueKey: "AF-1", assigneeId: 1, storyPoint: 10, estimatedStoryPoint: 10 }),
      testIssue({
        issueKey: "Q-1",
        typeName: "Defect",
        reporterName: "Zoe",
        assigneeId: 99,
        assigneeName: "Bob",
        ownerName: "Alice",
      }),
    ]);
    expect(rows[0].defect_count).toBe(1);
  });

  it("does not credit an engineer who only reported the defect", () => {
    const rows = build([
      done({ issueKey: "AF-1", assigneeId: 1, storyPoint: 10, estimatedStoryPoint: 10 }),
      testIssue({
        issueKey: "Q-1",
        typeName: "Defect",
        reporterName: "Alice",
        assigneeId: 99,
        assigneeName: "Bob",
        ownerName: null,
      }),
    ]);
    expect(rows[0].defect_count).toBe(0);
    expect(rows[0].score).toBe(10);
  });

  it("credits QA/TE on reporter or owner, not assignee-only", () => {
    const rows = build(
      [
        done({ issueKey: "AF-1", assigneeId: 3, storyPoint: 10, estimatedStoryPoint: 10 }),
        testIssue({
          issueKey: "Q-assigned",
          typeName: "Defect",
          reporterName: "Zoe",
          assigneeId: 3,
          assigneeName: "Cara",
          ownerName: null,
        }),
        testIssue({
          issueKey: "Q-reported",
          typeName: "Defect",
          reporterName: "Cara",
          assigneeId: 1,
          assigneeName: "Alice",
        }),
        testIssue({
          issueKey: "Q-owned",
          typeName: "Bug",
          reporterName: "Zoe",
          assigneeId: 1,
          ownerName: "Cara",
        }),
      ],
      [CARA]
    );
    expect(rows[0]).toMatchObject({ defect_count: 1, bug_count: 1 });
  });

  it("can go negative when bugs outweigh delivery", () => {
    const rows = build([
      done({ issueKey: "AF-1", assigneeId: 1, storyPoint: 1, estimatedStoryPoint: 1 }),
      ...withQuality("Bug", 3),
    ]);
    expect(rows[0].score).toBe(-5); // 1 − 6
  });

  // Only *completed* points feed the score; in-flight work earns nothing.
  it("ignores in-progress points", () => {
    const rows = build([inProgress({ issueKey: "AF-1", assigneeId: 1, storyPoint: 9, estimatedStoryPoint: 9 })]);
    expect(rows[0].score).toBe(0);
  });
});

describe("buildTeamRows — carry-over, velocity, sprint", () => {
  it("counts issues living in more than one sprint as carry-over", () => {
    const rows = build([
      todo({ issueKey: "AF-1", assigneeId: 1, sprintCount: 3 }),
      todo({ issueKey: "AF-2", assigneeId: 1, sprintCount: 1 }),
    ]);
    expect(rows[0].carry_over_rate).toBe(0.5);
    expect(rows[0].avg_sprint).toBe(3); // mean sprint count of carried issues only
  });

  it("reports no carry-over when every issue fits one sprint", () => {
    const rows = build([todo({ issueKey: "AF-1", assigneeId: 1, sprintCount: 1 })]);
    expect(rows[0].carry_over_rate).toBe(0);
    expect(rows[0].avg_sprint).toBe(0);
  });

  it("computes velocity as completed points per completed task", () => {
    const rows = build([
      done({ issueKey: "AF-1", assigneeId: 1, storyPoint: 8, estimatedStoryPoint: 8 }),
      done({ issueKey: "AF-2", assigneeId: 1, storyPoint: 4, estimatedStoryPoint: 4 }),
    ]);
    expect(rows[0].velocity).toBe(6);
  });

  it("reports zero velocity when nothing completed", () => {
    const rows = build([todo({ issueKey: "AF-1", assigneeId: 1 })]);
    expect(rows[0].velocity).toBe(0);
  });
});

describe("buildTeamRows — profile fields", () => {
  it("prefers the roster division over the stored jira role (§3.2)", () => {
    const rows = buildTeamRows({
      cfg,
      allIssues: [todo({ issueKey: "AF-1", assigneeId: 1 })],
      jiraUsers: [ALICE],
      startDate: "2026-01-05",
      endDate: "2026-01-05",
      divisionOf: new Map([[1, "Backend"]]),
    });
    expect(rows[0].role).toBe("Backend");
  });

  it("falls back to the stored jira role with no roster division", () => {
    expect(build([todo({ issueKey: "AF-1", assigneeId: 1 })])[0].role).toBe("Engineer");
  });

  // A roster division of "QA" makes someone QA even if their jira role isn't.
  it("uses the roster division to decide QA membership (§6.3)", () => {
    const rows = buildTeamRows({
      cfg,
      allIssues: [todo({ issueKey: "AF-1", assigneeId: 99, testerId: 1 })],
      jiraUsers: [ALICE],
      startDate: "2026-01-05",
      endDate: "2026-01-05",
      divisionOf: new Map([[1, "QA"]]),
    });
    expect(rows).toHaveLength(1); // tester credit only applies to QA
  });

  it("picks the most frequent project as primary", () => {
    const rows = build([
      todo({ issueKey: "AF-1", assigneeId: 1, projectKey: "AF" }),
      todo({ issueKey: "BF-1", assigneeId: 1, projectKey: "BF" }),
      todo({ issueKey: "BF-2", assigneeId: 1, projectKey: "BF" }),
    ]);
    expect(rows[0].primary_project_key).toBe("BF");
  });
});

describe("buildTeamRows — leave vs score and utilisation", () => {
  const week = { startDate: "2026-01-05", endDate: "2026-01-09" };

  it("lowers expected points and can flip utilisation without changing score", () => {
    const issues = [
      done({ issueKey: "AF-1", assigneeId: 1, storyPoint: 40, estimatedStoryPoint: 40 }),
    ];
    const leave = new Map<number, string[]>([[1, ["2026-01-07"]]]); // Wed
    const rows = buildTeamRows({
      cfg,
      allIssues: issues,
      jiraUsers: [ALICE],
      ...week,
      leaveDatesByUserId: leave,
    });
    // 50 × 4/5 = 40 expected; assigned 40 → ratio 1.0 AS_EXPECTED
    // without leave, expected 50, ratio 0.8 exactly — still not UNDER (< 0.8)
    expect(rows[0].leave_days).toBe(1);
    expect(rows[0].expected_points).toBe(40);
    expect(rows[0].score).toBe(40);
    expect(rows[0].utilization_ratio).toBe(1);
    expect(rows[0].utilization_status).toBe("AS_EXPECTED");
  });

  it("does not count weekend leave as a leave day for capacity", () => {
    const rows = buildTeamRows({
      cfg,
      allIssues: [done({ issueKey: "AF-1", assigneeId: 1, storyPoint: 10, estimatedStoryPoint: 10 })],
      jiraUsers: [ALICE],
      startDate: "2026-01-05",
      endDate: "2026-01-11",
      leaveDatesByUserId: new Map([[1, ["2026-01-10"]]]),
    });
    expect(rows[0].leave_days).toBe(0);
    expect(rows[0].expected_points).toBe(50);
  });

  it("sets utilisation UNKNOWN when leave covers every working day", () => {
    const rows = buildTeamRows({
      cfg,
      allIssues: [done({ issueKey: "AF-1", assigneeId: 1, storyPoint: 1, estimatedStoryPoint: 1 })],
      jiraUsers: [ALICE],
      startDate: "2026-01-05",
      endDate: "2026-01-09",
      leaveDatesByUserId: new Map([[1, ["2026-01-05", "2026-01-06", "2026-01-07", "2026-01-08", "2026-01-09"]]]),
    });
    expect(rows[0].expected_points).toBe(0);
    expect(rows[0].utilization_status).toBe("UNKNOWN");
    expect(rows[0].utilization_ratio).toBeNull();
    expect(rows[0].score).toBe(1);
  });
});
