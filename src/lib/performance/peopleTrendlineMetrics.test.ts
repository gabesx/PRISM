import { describe, expect, it, vi } from "vitest";
import { testCfg, testIssue } from "@/lib/performance/test-fixtures";
import { createPrismaMock } from "@/test/harness";
import type { ScmWindowRow } from "./scmWindow";

const db = createPrismaMock();
vi.mock("@/lib/db", () => ({ prisma: db.prisma }));
const { buildPeopleTrendline, aggregateTrendline } = await import("./peopleTrendlineData");
const { buildTeamRows } = await import("./team");
const { countMergedPrsByLogin, mergedPrsByLoginBucket } = await import("./githubPrCounts");
const { bucketKey } = await import("./peopleTrendline");
type PersonTrendInput = import("./peopleTrendlineData").PersonTrendInput;
type TrendSources = import("./peopleTrendlineData").TrendSources;

const cfg = testCfg();
const START = "2026-09-01";
const END = "2026-11-20";
const person = (over: Partial<PersonTrendInput> = {}): PersonTrendInput => ({ user_id: 1, name: "Alice", role: "Engineer", tribe: null, squad: null, isQa: false, jiraAccountId: null, githubLogin: null, table: {}, ...over });
const noExtras = (through: string | null = null): TrendSources => ({ jira: { through }, confluence: { through: null, byAccount: null }, github: { through: null, byLogin: null } });
const run = (issues: ReturnType<typeof testIssue>[], people: PersonTrendInput[], sources: TrendSources = noExtras()) =>
  buildPeopleTrendline({ cfg, issues, people, start: START, end: END, today: "2026-11-20", sources });
const sumOf = (a: (number | null)[] | undefined) => (a ?? []).reduce<number>((s, v) => s + (v ?? 0), 0);
const rest = (r: { before: number; after: number; undated: number } | undefined) => (r ? r.before + r.after + r.undated : 0);

const issues = [
  testIssue({ issueKey: "W-1", assigneeId: 1, createdDate: "2026-09-02", resolutionDate: "2026-09-10", statusName: "Done", storyPoint: 3, estimatedStoryPoint: 3 }),
  testIssue({ issueKey: "W-2", assigneeId: 1, createdDate: "2026-09-20", statusName: "In Progress", storyPoint: 5, estimatedStoryPoint: 5 }),
  testIssue({ issueKey: "W-3", assigneeId: 1, createdDate: "2026-11-02", resolutionDate: "2026-11-30", statusName: "Done", storyPoint: 8, estimatedStoryPoint: 8 }), // completed after the range
  testIssue({ issueKey: "W-4", assigneeId: 5, assigneeName: "Eve", testerId: 3, createdDate: "2026-10-01", resolutionDate: "2026-10-08", statusName: "Done", storyPoint: 4, estimatedStoryPoint: 4 }), // QA Cara is credited as tester
  // quality: engineer attribution = assignee or owner; QA = reporter or owner. Excluded issues still count for quality (the table does).
  testIssue({ issueKey: "D-1", typeName: "Defect", assigneeId: 1, assigneeName: "Alice", reporterName: "Cara", createdDate: "2026-09-08", statusName: "Done" }),
  testIssue({ issueKey: "D-2", typeName: "Defect", assigneeId: 2, assigneeName: "Bob", ownerName: "Alice", reporterName: "Cara", createdDate: "2026-10-14", statusName: "To Do" }),
  testIssue({ issueKey: "B-1", typeName: "Bug", assigneeId: 1, assigneeName: "Alice", reporterName: "Cara", createdDate: "2026-10-14", statusName: "Cancelled" }), // excluded status
  testIssue({ issueKey: "B-2", typeName: "Bug", assigneeId: 9, assigneeName: "Zed", reporterName: "Cara", createdDate: "2026-10-27", statusName: "To Do" }),
  testIssue({ issueKey: "B-3", typeName: "Bug", assigneeId: 9, assigneeName: "Zed", reporterName: "Cara", createdDate: null, updatedDate: "2026-11-04", statusName: "To Do" }), // no created date: the updated date
];

describe("every metric reconciles with the Team table's own column", () => {
  const users = [
    { id: 1, jiraAccountId: null, name: "Alice", role: "Engineer", level: null, tribe: null, squad: null },
    { id: 3, jiraAccountId: null, name: "Cara", role: "QA", level: null, tribe: null, squad: null },
  ];
  const team = buildTeamRows({ cfg, allIssues: issues, jiraUsers: users, startDate: START, endDate: END, divisionOf: new Map([[3, "QA"]]) });
  const trend = run(issues, [person(), person({ user_id: 3, name: "Cara", role: "QA", isQa: true })]);

  it.each([
    ["completed_points", "completed_point"],
    ["completed_tasks", "completed_task"],
    ["assigned_points", "total_point"],
    ["assigned_tasks", "total_task"],
    ["defects", "defect_count"],
    ["bugs", "bug_count"],
  ] as const)("%s = the table's %s (buckets + outside)", (metric, column) => {
    for (const p of trend.people) {
      const row = team.find((r) => r.user_id === p.user_id)!;
      expect(Math.round((sumOf(p.series[metric]) + rest(p.outside[metric])) * 100) / 100).toBe(row[column] as number);
    }
  });

  it("Defects and Bugs use the Quality attribution (engineer: assignee or owner; QA: reporter or owner), and count an excluded status", () => {
    const alice = trend.people.find((p) => p.user_id === 1)!;
    const cara = trend.people.find((p) => p.user_id === 3)!;
    expect(sumOf(alice.series.defects)).toBe(2); // D-1 as assignee, D-2 as owner
    expect(sumOf(alice.series.bugs)).toBe(1); // B-1: a cancelled bug is still a bug in the table
    expect(sumOf(cara.series.defects)).toBe(2); // reporter of D-1, D-2
    expect(sumOf(cara.series.bugs)).toBe(3); // reporter of B-1, B-2, B-3
  });

  it("Total (assigned) is placed in the week the issue was created, and Completed in the week it finished", () => {
    const alice = trend.people.find((p) => p.user_id === 1)!;
    const at = (k: string) => trend.buckets.jira!.findIndex((b) => b.key === k);
    expect(alice.series.assigned_points![at("2026-08-31")]).toBe(3); // created Wed 09-02
    expect(alice.series.completed_points![at("2026-09-07")]).toBe(3); // finished Thu 09-10
    expect(alice.outside.completed_points!.after).toBe(8); // W-3 finished 11-30, after the range
    expect(alice.series.bugs![at("2026-11-02")]).toBe(0); // Alice has no bug that week: B-3 is Zed's, not hers
    const cara = trend.people.find((p) => p.user_id === 3)!;
    expect(cara.series.completed_points![at("2026-10-05")]).toBe(4); // W-4, credited to the tester
  });

  it("a quality item with no created date falls back to its updated date, like the table", () => {
    const cara = trend.people.find((p) => p.user_id === 3)!;
    const at = (k: string) => trend.buckets.jira!.findIndex((b) => b.key === k);
    expect(cara.series.bugs![at("2026-11-02")]).toBe(1); // B-3, updated Wed 11-04
  });
});

describe("Confluence and GitHub", () => {
  const conf = new Map([["acc-1", { created: new Map([["2026-09-07", 2], ["2026-10-12", 1]]), updated: new Map([["2026-11-09", 4]]) }]]);
  const gh = new Map([["alice-gh", new Map([["2026-10-05", 3], ["2026-11-16", 1]])]]);
  const sources = (cThrough: string | null, gThrough: string | null): TrendSources => ({ jira: { through: null }, confluence: { through: cThrough, byAccount: conf }, github: { through: gThrough, byLogin: gh } });
  const ppl = [person({ jiraAccountId: "acc-1", githubLogin: "alice-gh", table: { confluence_created: 3, confluence_updated: 4, github_prs: 4, completed_points: 0 } }), person({ user_id: 2, name: "Bob" })];

  it("places pages and merged PRs in their weeks, and a person without an account or login is a real zero", () => {
    const t = run([], ppl, sources(null, null));
    const at = (k: string) => t.buckets.jira!.findIndex((b) => b.key === k);
    const a = t.people[0].series;
    expect(a.confluence_created![at("2026-09-07")]).toBe(2);
    expect(a.confluence_updated![at("2026-11-09")]).toBe(4);
    expect(a.github_prs![at("2026-10-05")]).toBe(3);
    expect(sumOf(t.people[1].series.confluence_created)).toBe(0);
    expect(sumOf(t.people[1].series.github_prs)).toBe(0);
    expect(t.people[1].series.github_prs!.every((v) => v === 0)).toBe(true);
  });

  it("buckets reconcile with the table figure echoed for the person", () => {
    const t = run([], ppl, sources(null, null));
    const a = t.people[0];
    expect(sumOf(a.series.confluence_created)).toBe(a.table.confluence_created);
    expect(sumOf(a.series.confluence_updated)).toBe(a.table.confluence_updated);
    expect(sumOf(a.series.github_prs)).toBe(a.table.github_prs);
  });

  it("each source has its own sync gap: a stale Confluence sync nulls only Confluence, not Jira or GitHub", () => {
    const t = run([], ppl, sources("2026-10-18", "2026-11-20"));
    const conflStates = t.buckets.confluence!;
    expect(conflStates.filter((b) => b.missing).length).toBeGreaterThan(0);
    expect(t.buckets.github!.some((b) => b.missing)).toBe(false);
    expect(t.buckets.jira!.some((b) => b.missing)).toBe(false);
    const a = t.people[0].series;
    expect(a.confluence_updated![a.confluence_updated!.length - 1]).toBeNull();
    expect(a.github_prs![a.github_prs!.length - 1]).toBe(1);
    expect(a.completed_points!.every((v) => v === 0)).toBe(true);
  });

  it("a source that is off is left out of the metrics entirely (never zeros)", () => {
    const t = buildPeopleTrendline({ cfg, issues: [], people: ppl, start: START, end: END, today: "2026-11-20", sources: noExtras() });
    expect(t.metrics).toEqual(["completed_points", "completed_tasks", "assigned_points", "assigned_tasks", "defects", "bugs"]);
    expect(t.buckets.confluence).toBeUndefined();
    expect(t.buckets.github).toBeUndefined();
    expect(t.people[0].series.github_prs).toBeUndefined();
    expect(t.people[0].table.github_prs).toBeUndefined();
    expect(t.metrics).not.toContain("confluence_created");
  });

  it("a trend is computed per metric with that metric's own floor", () => {
    const t = run([], ppl, sources(null, null));
    expect(Object.keys(t.people[0].trend).sort()).toEqual([...t.metrics].sort());
  });
});

describe("merged PRs by week sum to the Team table's merged-PR count", () => {
  const row = (over: Partial<ScmWindowRow>): ScmWindowRow => ({ kind: "pr", state: "merged", title: null, url: null, authorName: null, authorHandle: "Alice-GH", occurredAt: "2026-10-06T10:00:00.000Z", metadata: null, repositoryId: null, repositoryFullName: null, ...over });
  const rows = [
    row({}),
    row({ occurredAt: "2026-10-07T23:30:00.000Z" }),
    row({ kind: "mr", occurredAt: "2026-11-17T01:00:00.000Z" }),
    row({ state: "open" }), // not merged
    row({ kind: "commit" }), // not a PR
    row({ occurredAt: "2026-12-01T00:00:00.000Z" }), // after the range
    row({ authorHandle: "  " }), // no author
    row({ authorHandle: "bob-gh", occurredAt: "2026-09-02T00:00:00.000Z" }),
  ];
  const start = new Date(`${START}T00:00:00.000Z`);
  const end = new Date(`${END}T23:59:59.999Z`);
  it("same filters, same logins, same total per login", () => {
    const totals = countMergedPrsByLogin(rows, start, end);
    const buckets = mergedPrsByLoginBucket(rows, start, end, (iso) => bucketKey(iso.slice(0, 10), "week"));
    expect([...buckets.keys()].sort()).toEqual([...totals.keys()].sort());
    for (const [login, n] of totals) expect([...buckets.get(login)!.values()].reduce((a, b) => a + b, 0)).toBe(n);
    expect(totals.get("alice-gh")).toBe(3);
    expect(buckets.get("alice-gh")!.get("2026-10-05")).toBe(2);
  });
});

describe("squad and tribe view (aggregateTrendline)", () => {
  const users = [
    { id: 1, jiraAccountId: null, name: "Alice", role: "Engineer", level: null, tribe: "Commerce", squad: "Checkout" },
    { id: 2, jiraAccountId: null, name: "Bob", role: "Engineer", level: null, tribe: "Commerce", squad: "Checkout" },
    { id: 3, jiraAccountId: null, name: "Cara", role: "Engineer", level: null, tribe: "Logistics", squad: "Fleet" },
    { id: 4, jiraAccountId: null, name: "Dani", role: "Engineer", level: null, tribe: null, squad: null },
  ];
  const grp = [
    testIssue({ issueKey: "G-1", assigneeId: 1, assigneeName: "Alice", createdDate: "2026-09-02", resolutionDate: "2026-09-10", statusName: "Done", storyPoint: 3, estimatedStoryPoint: 3 }),
    testIssue({ issueKey: "G-2", assigneeId: 2, assigneeName: "Bob", createdDate: "2026-09-03", resolutionDate: "2026-09-11", statusName: "Done", storyPoint: 5, estimatedStoryPoint: 5 }),
    testIssue({ issueKey: "G-3", assigneeId: 3, assigneeName: "Cara", createdDate: "2026-10-05", resolutionDate: "2026-10-09", statusName: "Done", storyPoint: 2, estimatedStoryPoint: 2 }),
    testIssue({ issueKey: "G-4", assigneeId: 4, assigneeName: "Dani", createdDate: "2026-10-12", statusName: "In Progress", storyPoint: 8, estimatedStoryPoint: 8 }),
    testIssue({ issueKey: "G-5", typeName: "Bug", assigneeId: 1, assigneeName: "Alice", createdDate: "2026-09-21", statusName: "To Do" }),
  ];
  const team = buildTeamRows({ cfg, allIssues: grp, jiraUsers: users, startDate: START, endDate: END });
  const people = users.map((u) => {
    const r = team.find((x) => x.user_id === u.id);
    return person({ user_id: u.id, name: u.name, tribe: u.tribe, squad: u.squad, table: { completed_points: r?.completed_point ?? 0, completed_tasks: r?.completed_task ?? 0, assigned_points: r?.total_point ?? 0, assigned_tasks: r?.total_task ?? 0, defects: r?.defect_count ?? 0, bugs: r?.bug_count ?? 0 } });
  });

  for (const dimension of ["squad", "tribe"] as const) {
    it(`${dimension}: one entry per group, sums equal the table's rollup row for every metric, Unassigned for people with none`, async () => {
            const { rollupBy } = await import("./team");
      const t = aggregateTrendline(run(grp, people), dimension);
      const rollups = rollupBy(team, dimension);
      expect(t.group).toBe(dimension);
      expect(t.people.map((p) => p.name).sort()).toEqual(rollups.map((r) => r.key).sort());
      const cols = { completed_points: "completed_point", completed_tasks: "completed_task", assigned_points: "total_point", assigned_tasks: "total_task", defects: "defect_count", bugs: "bug_count" } as const;
      for (const g of t.people) {
        const row = rollups.find((r) => r.key === g.name)! as unknown as Record<string, number>;
        expect(g.members).toBe(row.member_count);
        for (const [metric, col] of Object.entries(cols)) {
          const m = metric as keyof typeof cols;
          expect(g.table[m]).toBe(row[col]);
          expect(Math.round((sumOf(g.series[m]) + rest(g.outside[m])) * 100) / 100).toBe(row[col]);
        }
      }
      expect(t.people.some((p) => p.name === "Unassigned")).toBe(true);
    });
  }

  it("sums a group's members bucket by bucket and orders groups like the rollups (most completed first)", async () => {
        const t = aggregateTrendline(run(grp, people), "squad");
    const checkout = t.people.find((p) => p.name === "Checkout")!;
    const wk = t.buckets.jira!.findIndex((b) => b.key === "2026-09-07");
    expect(checkout.series.completed_points![wk]).toBe(8); // Alice 3 + Bob 5, both finished that week
    expect(checkout.series.completed_tasks![wk]).toBe(2);
    expect(t.people[0].name).toBe("Checkout");
  });

  it("an unknown bucket stays unknown for the group (never read as zero), and the trend is computed on the group's own series", async () => {
        const t = aggregateTrendline(run(grp, people, noExtras("2026-11-08")), "squad");
    const g = t.people[0];
    expect(g.series.completed_points!.slice(-2)).toEqual([null, null]);
    expect(["steady", "na", "rising", "falling"]).toContain(g.trend.completed_points!.direction);
    expect(t.people.every((p) => p.trend.completed_points!.direction !== undefined)).toBe(true);
  });
});
