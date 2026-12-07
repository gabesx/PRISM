import { describe, expect, it } from "vitest";
import {
  ATTENTION_NAME_CAP,
  attentionSummary,
  estimationBreakdown,
  kpiState,
  rollupBy,
  sortRollupRows,
  sortRows,
  summarize,
  workStatusBreakdown,
  type TeamRow,
} from "@/lib/performance/team";
import { testCfg, testRow } from "@/lib/performance/test-fixtures";

describe("kpiState", () => {
  const cfg = testCfg();

  it("is red when nothing is assigned", () => {
    expect(kpiState(0, 0, cfg)).toBe("red");
  });

  it("uses green ≥ 0.9 and yellow ≥ 0.7 thresholds", () => {
    expect(kpiState(10, 9, cfg)).toBe("green");
    expect(kpiState(10, 7, cfg)).toBe("yellow");
    expect(kpiState(10, 6, cfg)).toBe("red");
  });
});

describe("summarize + rollupBy reconciliation", () => {
  const rows = [
    testRow({
      user_id: 1,
      name: "Alice",
      squad: "Alpha",
      tribe: "Platform",
      total_task: 4,
      total_point: 10,
      completed_task: 2,
      completed_point: 5,
      in_progress_task: 1,
      in_progress_point: 3,
      backlog_task: 1,
      backlog_point: 2,
      expected_points: 20,
      defect_count: 1,
      bug_count: 2,
      confluence_created: 3,
      confluence_updated: 1,
      github_pr_total: 5,
      carry_over_rate: 0.25,
      score: 1,
      kpi_state: "red",
      completion_rate: 0.5,
    }),
    testRow({
      user_id: 2,
      name: "Bob",
      squad: "Beta",
      tribe: "Platform",
      total_task: 2,
      total_point: 8,
      completed_task: 2,
      completed_point: 8,
      in_progress_task: 0,
      in_progress_point: 0,
      backlog_task: 0,
      backlog_point: 0,
      expected_points: 20,
      defect_count: 0,
      bug_count: 1,
      confluence_created: 0,
      confluence_updated: 2,
      github_pr_total: 1,
      carry_over_rate: 0,
      score: 8,
      kpi_state: "green",
      completion_rate: 1,
    }),
    testRow({
      user_id: 3,
      name: "Carol",
      squad: null,
      tribe: null,
      total_task: 1,
      total_point: 2,
      completed_task: 0,
      completed_point: 0,
      in_progress_task: 0,
      in_progress_point: 0,
      backlog_task: 1,
      backlog_point: 2,
      expected_points: 10,
      defect_count: 0,
      bug_count: 0,
      carry_over_rate: 0,
      score: 0,
      kpi_state: "red",
      completion_rate: 0,
    }),
  ];

  it("summarize totals match the fixture set (§13-style lock)", () => {
    const s = summarize(rows);
    expect(s.member_count).toBe(3);
    expect(s.total_assigned_point).toBe(20);
    expect(s.total_completed_point).toBe(13);
    expect(s.total_expected_points).toBe(50);
    expect(s.team_completion_rate).toBe(0.65);
    expect(s.avg_score).toBe(3); // (1+8+0)/3
    expect(s.work_status_breakdown).toEqual(workStatusBreakdown(rows));
    const status = s.work_status_breakdown!;
    expect(status.backlog_point + status.in_progress_point + status.completed_point).toBe(
      s.total_assigned_point
    );
  });

  it("estimationBreakdown counts dominant classes per member", () => {
    const breakdown = estimationBreakdown(rows);
    expect(breakdown.ON_TIME).toBe(3);
    expect(breakdown.UNKNOWN).toBe(0);
    expect(breakdown.ON_TIME + breakdown.UNDER_ESTIMATE + breakdown.OVER_ESTIMATE + breakdown.UNKNOWN).toBe(
      rows.length
    );
  });

  it("rollupBy squads reconciles to summarize totals", () => {
    const squads = rollupBy(rows, "squad");
    expect(squads.map((r) => r.key).sort()).toEqual(["Alpha", "Beta", "Unassigned"]);

    const sumMembers = squads.reduce((n, r) => n + r.member_count, 0);
    const sumAssigned = squads.reduce((n, r) => n + r.total_point, 0);
    const sumCompleted = squads.reduce((n, r) => n + r.completed_point, 0);
    const sumExpected = squads.reduce((n, r) => n + r.expected_points, 0);
    const sumBugs = squads.reduce((n, r) => n + r.bug_count, 0);

    const s = summarize(rows);
    expect(sumMembers).toBe(s.member_count);
    expect(sumAssigned).toBe(s.total_assigned_point);
    expect(sumCompleted).toBe(s.total_completed_point);
    expect(sumExpected).toBe(s.total_expected_points);
    expect(sumBugs).toBe(3);
    expect(squads.reduce((n, r) => n + r.confluence_created, 0)).toBe(3);
    expect(squads.reduce((n, r) => n + r.github_pr_total, 0)).toBe(6);

    // sorted by completed_point desc
    expect(squads[0].key).toBe("Beta");
  });

  it("rollupBy tribes reconciles member and point totals", () => {
    const tribes = rollupBy(rows, "tribe");
    const platform = tribes.find((t) => t.key === "Platform");
    const unassigned = tribes.find((t) => t.key === "Unassigned");
    expect(platform?.member_count).toBe(2);
    expect(platform?.completed_point).toBe(13);
    expect(unassigned?.member_count).toBe(1);
  });
});

describe("attentionSummary", () => {
  const cfg = testCfg();
  const green = (over: Partial<TeamRow>) =>
    testRow({ kpi_state: "green", completion_rate: 1, utilization_status: "AS_EXPECTED", ...over });

  it("counts every signal but names only people who trip one", () => {
    const a = attentionSummary(
      [
        green({ user_id: 1, name: "Ada", kpi_state: "red", completion_rate: 0.4 }),
        green({ user_id: 2, name: "Budi", utilization_status: "OVER_UTILIZED" }),
        green({ user_id: 3, name: "Citra", carry_over_rate: 0.6 }),
        green({ user_id: 4, name: "Dedi", carry_over_rate: 0.49 }),
      ],
      cfg
    );
    expect(a.counts).toEqual({ red_kpi: 1, over_utilized: 1, high_carry_over: 1 });
    expect(a.total).toBe(3);
    // Ada is furthest behind; Citra beats Budi on the carry-over tiebreak.
    expect(a.people.map((p) => p.name)).toEqual(["Ada", "Citra", "Budi"]);
  });

  it("lists a person once, ranked by how many signals they trip", () => {
    const a = attentionSummary(
      [
        green({ user_id: 1, name: "Ada", kpi_state: "red", completion_rate: 0.1 }),
        green({
          user_id: 2,
          name: "Budi",
          kpi_state: "red",
          completion_rate: 0.5,
          utilization_status: "OVER_UTILIZED",
          carry_over_rate: 0.8,
        }),
      ],
      cfg
    );
    // Budi trips three signals, Ada one — even though Ada is further behind.
    expect(a.people.map((p) => p.name)).toEqual(["Budi", "Ada"]);
    expect(a.people[0].reasons).toEqual(["red_kpi", "over_utilized", "high_carry_over"]);
    expect(a.total).toBe(2);
    expect(a.counts.red_kpi).toBe(2);
  });

  it("breaks ties on completion rate ascending, then name", () => {
    const a = attentionSummary(
      [
        green({ user_id: 1, name: "Zara", kpi_state: "red", completion_rate: 0.3 }),
        green({ user_id: 2, name: "Ada", kpi_state: "red", completion_rate: 0.3 }),
        green({ user_id: 3, name: "Budi", kpi_state: "red", completion_rate: 0.1 }),
      ],
      cfg
    );
    expect(a.people.map((p) => p.name)).toEqual(["Budi", "Ada", "Zara"]);
  });

  it("caps the named list and leaves the remainder in total", () => {
    const rows = Array.from({ length: 14 }, (_, i) =>
      green({ user_id: i + 1, name: `P${i}`, kpi_state: "red", completion_rate: i / 100 })
    );
    const a = attentionSummary(rows, cfg);
    expect(a.people).toHaveLength(ATTENTION_NAME_CAP);
    expect(a.total).toBe(14);
    expect(a.counts.red_kpi).toBe(14);
  });

  it("is empty when the whole team is healthy", () => {
    const a = attentionSummary([green({ user_id: 1 }), green({ user_id: 2, name: "Budi" })], cfg);
    expect(a.total).toBe(0);
    expect(a.people).toEqual([]);
    expect(a.counts).toEqual({ red_kpi: 0, over_utilized: 0, high_carry_over: 0 });
  });

  it("reads the carry-over threshold from settings, inclusive at the boundary", () => {
    const rows = [green({ carry_over_rate: 0.4 })];
    expect(attentionSummary(rows, cfg).total).toBe(0);
    expect(attentionSummary(rows, testCfg({ highCarryOverMinRate: 0.4 })).total).toBe(1);
    expect(attentionSummary(rows, testCfg({ highCarryOverMinRate: 0.41 })).total).toBe(0);
  });

  it("echoes the threshold it used so the UI can label it", () => {
    expect(attentionSummary([], testCfg({ highCarryOverMinRate: 0.35 })).high_carry_over_min_rate).toBe(
      0.35
    );
  });

  it("never lists PMs or EMs, however red their row is", () => {
    const rows = [
      green({ user_id: 1, name: "Ada", role: "PM", kpi_state: "red", completion_rate: 0.1 }),
      green({ user_id: 2, name: "Budi", role: "EM", utilization_status: "OVER_UTILIZED" }),
      green({ user_id: 3, name: "Citra", role: "em", carry_over_rate: 0.9 }), // case-insensitive
      green({ user_id: 4, name: "Dedi", role: "Engineer", kpi_state: "red", completion_rate: 0.2 }),
    ];
    const a = attentionSummary(rows, cfg);
    expect(a.people.map((p) => p.name)).toEqual(["Dedi"]);
    expect(a.total).toBe(1);
    expect(a.counts).toEqual({ red_kpi: 1, over_utilized: 0, high_carry_over: 0 });
  });

  it("excludes nobody when the setting is emptied out", () => {
    const rows = [green({ user_id: 1, name: "Ada", role: "PM", kpi_state: "red" })];
    const a = attentionSummary(rows, testCfg({ attentionExcludedRoles: [] }));
    expect(a.people.map((p) => p.name)).toEqual(["Ada"]);
  });
});

describe("sortRows", () => {
  it("orders by total_point descending", () => {
    const rows = [testRow({ name: "A", total_point: 1 }), testRow({ name: "B", total_point: 10 })];
    expect(sortRows(rows, "total_point", "desc").map((r) => r.name)).toEqual(["B", "A"]);
  });

  it("orders by role alphabetically", () => {
    const rows = [testRow({ name: "A", role: "QA" }), testRow({ name: "B", role: "Engineer" })];
    expect(sortRows(rows, "role", "asc").map((r) => r.role)).toEqual(["Engineer", "QA"]);
  });

  it("orders by github_pr_total and confluence_created", () => {
    const rows = [
      testRow({ name: "A", github_pr_total: 1, confluence_created: 9 }),
      testRow({ name: "B", github_pr_total: 4, confluence_created: 1 }),
    ];
    expect(sortRows(rows, "github_pr_total", "desc").map((r) => r.name)).toEqual(["B", "A"]);
    expect(sortRows(rows, "confluence_created", "desc").map((r) => r.name)).toEqual(["A", "B"]);
  });
});

describe("sortRollupRows", () => {
  const people = [
    testRow({ name: "Ada", squad: "Alpha", tribe: "Platform", completed_point: 8, total_point: 10 }),
    testRow({ name: "Budi", squad: "Beta", tribe: "Product", completed_point: 2, total_point: 10 }),
  ];

  it("orders groups by key", () => {
    const groups = rollupBy(people, "squad");
    expect(sortRollupRows(groups, "key", "asc").map((r) => r.key)).toEqual(["Alpha", "Beta"]);
  });

  it("orders groups by completed_point", () => {
    const groups = rollupBy(people, "squad");
    expect(sortRollupRows(groups, "completed_point", "asc").map((r) => r.key)).toEqual(["Beta", "Alpha"]);
  });
});
