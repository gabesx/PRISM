import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { testCfg, testIssue, testJiraUser, testRoster, testRow, testUser } from "@/lib/performance/test-fixtures";
import type { ActorContext } from "@/lib/performance/actor";

vi.mock("@/lib/settings", () => ({
  getSetting: async () => 3,
  getCacheVersion: async () => 1,
}));

let actorContext: ActorContext;
vi.mock("@/lib/performance/actor", () => ({ loadActorContext: async () => actorContext }));

const loadIssuesCached = vi.fn();
vi.mock("@/lib/performance/issues", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/performance/issues")>()),
  loadIssuesCached: (...args: unknown[]) => loadIssuesCached(...args),
}));

const buildTeamRows = vi.fn();
vi.mock("@/lib/performance/team", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/performance/team")>()),
  buildTeamRows: (...args: unknown[]) => buildTeamRows(...args),
}));

const loadLeaveDatesByUserId = vi.fn();
const loadLeaveDaysInRange = vi.fn();
vi.mock("@/lib/performance/leave", () => ({
  loadLeaveDatesByUserId: (...args: unknown[]) => loadLeaveDatesByUserId(...args),
  loadLeaveDaysInRange: (...args: unknown[]) => loadLeaveDaysInRange(...args),
}));

// Unmocked, this reaches Prisma: green locally (the real DB via .env), red in CI.
const loadScheduleLinks = vi.fn();
vi.mock("@/lib/performance/issueLinks", () => ({
  loadScheduleLinks: (...args: unknown[]) => loadScheduleLinks(...args),
}));

const currentUser = vi.fn();
vi.mock("@/lib/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth")>()),
  getCurrentUser: () => currentUser(),
}));

const { GET } = await import("./route");

const ALICE = testJiraUser({ id: 1, name: "Alice", jiraAccountId: "acc-alice", squad: "Checkout" });

function actorWithScope(visibleIds: number[] | null): ActorContext {
  return {
    // TTL 0 keeps `cached` out of the way — each test sees a real build.
    cfg: testCfg({ cacheMinutesTeam: 0 }),
    jiraUsers: [ALICE],
    roster: testRoster({ 1: "Backend" }, { githubLoginOf: new Map([[1, "alice-gh"]]) }),
    visibleIds,
  };
}

const call = (range = "start_date=2026-07-06") =>
  GET(new NextRequest(`http://localhost/api/performance/workload?${range}`));

beforeEach(() => {
  loadIssuesCached.mockReset();
  buildTeamRows.mockReset();
  loadLeaveDatesByUserId.mockReset();
  loadLeaveDaysInRange.mockReset();
  loadScheduleLinks.mockReset();
  loadScheduleLinks.mockResolvedValue([]);
  currentUser.mockReset();
  currentUser.mockResolvedValue(testUser({ role: "admin" }));
  actorContext = actorWithScope(null);
  loadLeaveDatesByUserId.mockResolvedValue(new Map());
  loadLeaveDaysInRange.mockResolvedValue([]);

  loadIssuesCached.mockResolvedValue({
    value: { issues: [], mode: "jira_table_history", latestCreatedDate: "2026-07-07" },
    refreshed: false,
    version: 1,
  });

  buildTeamRows.mockReturnValue([
    testRow({
      user_id: 1,
      name: "Alice",
      role: "Backend",
      level: "Senior",
      tribe: "Platform",
      squad: "Checkout",
    }),
  ]);
});

describe("GET /api/performance/workload — people directory fields", () => {
  it("carries role, level, tribe, GitHub login, and total SP on each person", async () => {
    const body = await (await call()).json();
    expect(body.people).toHaveLength(1);
    expect(body.people[0]).toMatchObject({
      userId: 1,
      role: "Backend",
      level: "Senior",
      tribe: "Platform",
      githubLogin: "alice-gh",
      totalSp: 10, // testRow()'s default total_point
    });
  });

  it("nulls the GitHub login when the roster has no mapping for that person", async () => {
    actorContext = actorWithScope(null);
    actorContext.roster.githubLoginOf.delete(1);
    const body = await (await call()).json();
    expect(body.people[0].githubLogin).toBeNull();
  });

  it("never gates role/tribe/githubLogin behind isAdmin — a non-admin with page access still gets them, only utilization and level are stripped", async () => {
    currentUser.mockResolvedValue(testUser({ role: "supervisor" }));
    const body = await (await call()).json();
    expect(body.people).toHaveLength(1);
    expect(body.people[0]).toMatchObject({
      userId: 1,
      role: "Backend",
      level: null,
      tribe: "Platform",
      githubLogin: "alice-gh",
      utilizationStatus: null,
      utilizationRatio: null,
    });
  });

  it("carries level for an admin", async () => {
    const body = await (await call()).json();
    expect(body.people[0].level).toBe("Senior");
  });

  it("passes loaded leave dates into buildTeamRows", async () => {
    const leave = new Map([[1, ["2026-07-07"]]]);
    loadLeaveDatesByUserId.mockResolvedValue(leave);
    await call();
    expect(loadLeaveDatesByUserId).toHaveBeenCalledWith([1]);
    expect(buildTeamRows).toHaveBeenCalledWith(expect.objectContaining({ leaveDatesByUserId: leave }));
  });
});

describe("GET /api/performance/workload — schedule", () => {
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

  it("attaches weekday holidays and leave bars for the range", async () => {
    actorContext.cfg = testCfg({
      cacheMinutesTeam: 0,
      useIndonesianHolidays: true,
      indonesianHolidays: ["2026-07-08", "2026-07-11"],
    });
    loadLeaveDaysInRange.mockResolvedValue([
      { jiraUserId: 1, onDate: "2026-07-07", reason: "sick" },
      { jiraUserId: 1, onDate: "2026-07-08", reason: "sick" },
      { jiraUserId: 1, onDate: "2026-07-09", reason: "annual" },
    ]);
    const body = await (await call("start_date=2026-07-06&end_date=2026-07-17")).json();
    expect(loadLeaveDaysInRange).toHaveBeenCalledWith([1], "2026-07-06", "2026-07-17");
    expect(body.schedule.holidays).toEqual(["2026-07-08"]);
    expect(body.schedule.leave).toEqual([
      {
        userId: 1,
        bars: [
          { kind: "sick", start: "2026-07-07", end: "2026-07-08" },
          { kind: "annual", start: "2026-07-09", end: "2026-07-09" },
        ],
      },
    ]);
  });
});

describe("GET /api/performance/workload — shared build for links and leave", () => {
  const link = (from: string, to: string) => ({
    from,
    to,
    type: "Blocks",
    fromLabel: "blocks",
    toLabel: "is blocked by",
  });

  it("reads links and leave once, not again when only the lock changes", async () => {
    actorContext.cfg = testCfg({ cacheMinutesTeam: 5 });
    // A range no other test uses, so the in-memory cache starts cold.
    const range = "start_date=2026-03-02&end_date=2026-03-13";
    await call(range);
    await call(`${range}&squad=Checkout`);
    await call(`${range}&project=AF`);
    expect(loadScheduleLinks).toHaveBeenCalledTimes(1);
    expect(loadLeaveDaysInRange).toHaveBeenCalledTimes(1);
  });

  it("narrows cached links and leave to the actor's visibility scope", async () => {
    loadIssuesCached.mockResolvedValue({
      value: {
        issues: [
          testIssue({ issueKey: "AF-10", statusName: "In Progress", statusCategory: "indeterminate", assigneeId: 1, createdDate: "2026-07-06" }),
          testIssue({ issueKey: "AF-99", statusName: "In Progress", statusCategory: "indeterminate", assigneeId: 2, createdDate: "2026-07-06" }),
        ],
        mode: "jira_table_history",
        latestCreatedDate: "2026-07-07",
      },
      refreshed: false,
      version: 1,
    });
    loadScheduleLinks.mockResolvedValue([link("AF-10", "AF-50"), link("AF-98", "AF-99")]);
    loadLeaveDaysInRange.mockResolvedValue([
      { jiraUserId: 1, onDate: "2026-07-07", reason: "sick" },
      { jiraUserId: 2, onDate: "2026-07-07", reason: "sick" },
    ]);
    actorContext = actorWithScope([1]);
    const body = await (await call("start_date=2026-07-06&end_date=2026-07-17")).json();
    expect(body.schedule.links).toEqual([link("AF-10", "AF-50")]);
    expect(body.schedule.leave.map((l: { userId: number }) => l.userId)).toEqual([1]);
  });
});

describe("GET /api/performance/workload — non-admin stats", () => {
  it("returns null, not zero, for the admin-only utilization counts", async () => {
    currentUser.mockResolvedValue(testUser({ role: "manager" }));
    const body = await (await call("start_date=2026-06-01&end_date=2026-06-12")).json();
    expect(body.stats.people_over).toBeNull();
    expect(body.stats.people_under).toBeNull();
    expect(body.stats.people_on_track).toBeNull();
    expect(body.stats.avg_utilization_pct).toBeNull();
  });
});

describe("GET /api/performance/workload — WIP-excluded issue types", () => {
  it("drops an excluded type from the schedule's in-progress card and the WIP matrix", async () => {
    loadIssuesCached.mockResolvedValue({
      value: {
        issues: [
          testIssue({
            issueKey: "AF-20",
            typeName: "Story",
            statusName: "In Progress",
            statusCategory: "indeterminate",
            assigneeId: 1,
            createdDate: "2026-07-06",
          }),
          testIssue({
            issueKey: "AF-21",
            typeName: "Task",
            statusName: "In Progress",
            statusCategory: "indeterminate",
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
    actorContext.cfg = testCfg({ cacheMinutesTeam: 0, wipExcludedIssueTypes: ["Story"] });

    const body = await (await call("start_date=2026-07-06&end_date=2026-07-17")).json();

    const scheduleKeys = (body.schedule.in_progress as { epics: { tasks: { issueKey: string }[] }[] }[]).flatMap(
      (p) => p.epics.flatMap((e) => e.tasks.map((t) => t.issueKey))
    );
    expect(scheduleKeys).toEqual(["AF-21"]);

    const wipIssueCount = (body.matrix.cells as { issueCount: number }[]).reduce(
      (s, c) => s + c.issueCount,
      0
    );
    expect(wipIssueCount).toBe(1);
  });
});
