import { beforeEach, describe, expect, it, vi } from "vitest";

const findManyIssues = vi.fn();
const findManyHistory = vi.fn();
vi.mock("@/lib/db", () => ({
  prisma: {
    jiraIssue: { findMany: (...args: unknown[]) => findManyIssues(...args) },
    jiraTableHistory: { findMany: (...args: unknown[]) => findManyHistory(...args) },
  },
}));

import { collectProjectStatus, PROJECT_STATUS_DEFAULTS } from "@/lib/performance/projectStatus";

function issueRow(over: Partial<Record<string, unknown>> = {}) {
  return {
    issueKey: "OPK-1",
    summary: "Ship it",
    updatedDate: new Date("2026-08-15T00:00:00Z"),
    resolutionDate: null,
    parentKey: null,
    parentSummary: null,
    parentType: null,
    inProgressDurationSeconds: null,
    project: { projectKey: "OPK" },
    status: { name: "In Progress" },
    issueType: { name: "Task" },
    assignee: { name: "Ada" },
    ...over,
  };
}

describe("collectProjectStatus", () => {
  const since = new Date("2026-08-10T17:00:00Z"); // Mon 00:00 WIB
  const until = new Date("2026-08-17T17:00:00Z"); // next Mon 00:00 WIB

  beforeEach(() => {
    findManyIssues.mockReset();
    findManyHistory.mockReset();
    findManyIssues.mockResolvedValue([]);
    findManyHistory.mockResolvedValue([]);
  });

  it("bounds the in-progress history query to the same lookback window as the issue query", async () => {
    findManyIssues.mockResolvedValue([issueRow()]);
    await collectProjectStatus({ since, until, cfg: PROJECT_STATUS_DEFAULTS });

    expect(findManyHistory).toHaveBeenCalledTimes(1);
    const [issueArgs] = findManyIssues.mock.calls[0];
    const [historyArgs] = findManyHistory.mock.calls[0];
    const windowStart = (issueArgs.where.updatedDate as { gte: Date }).gte;
    expect((historyArgs.where.syncedAt as { gte: Date }).gte).toEqual(windowStart);
    // lookbackDays (14) reaches further back than `since` here, so the bound
    // is the wider lookback window, not the narrower change window.
    expect(windowStart.toISOString()).toBe(
      new Date(until.getTime() - PROJECT_STATUS_DEFAULTS.lookbackDays * 86_400_000).toISOString()
    );
  });

  it("skips the history query entirely when nothing is in progress", async () => {
    findManyIssues.mockResolvedValue([issueRow({ status: { name: "Done" } })]);
    await collectProjectStatus({ since, until, cfg: PROJECT_STATUS_DEFAULTS });
    expect(findManyHistory).not.toHaveBeenCalled();
  });

  it("measures in-progress age from the trailing run of history snapshots", async () => {
    findManyIssues.mockResolvedValue([issueRow()]);
    findManyHistory.mockResolvedValue([
      { issuekey: "OPK-1", status: "To Do", syncedAt: new Date("2026-08-02T00:00:00Z"), updatedDate: null },
      {
        issuekey: "OPK-1",
        status: "In Progress",
        syncedAt: new Date("2026-08-11T17:00:00Z"), // 6 days before `until` — past the 5-day stale rule
        updatedDate: null,
      },
    ]);
    const report = await collectProjectStatus({ since, until, cfg: PROJECT_STATUS_DEFAULTS });
    const [project] = report.projects;
    expect(project.stuck[0]?.age).toBe("6d in progress");
  });

  it("carries the exact issues behind each in-progress/acceptance/todo count", async () => {
    findManyIssues.mockResolvedValue([
      issueRow({ issueKey: "OPK-1", status: { name: "In Progress" } }),
      issueRow({ issueKey: "OPK-2", status: { name: "Waiting for acceptance" } }),
      issueRow({ issueKey: "OPK-3", status: { name: "To Do" } }),
    ]);
    const report = await collectProjectStatus({ since, until, cfg: PROJECT_STATUS_DEFAULTS });
    const [project] = report.projects;
    expect(project.inProgress).toBe(project.inProgressIssues.length);
    expect(project.acceptance).toBe(project.acceptanceIssues.length);
    expect(project.todo).toBe(project.todoIssues.length);
    expect(project.inProgressIssues.map((i) => i.key)).toEqual(["OPK-1"]);
    expect(project.acceptanceIssues.map((i) => i.key)).toEqual(["OPK-2"]);
    expect(project.todoIssues.map((i) => i.key)).toEqual(["OPK-3"]);
  });

  it("narrows each test-execution bucket to issues of a configured test issue type", async () => {
    findManyIssues.mockResolvedValue([
      // Waiting for test: one Test Execution, one plain Task — only the
      // Test Execution should count toward testingTestExecutions.
      issueRow({ issueKey: "OPK-1", status: { name: "Waiting for test" }, issueType: { name: "Test Execution" } }),
      issueRow({ issueKey: "OPK-2", status: { name: "Waiting for test" }, issueType: { name: "Task" } }),
      issueRow({ issueKey: "OPK-3", status: { name: "In Progress" }, issueType: { name: "Test Execution" } }),
      issueRow({ issueKey: "OPK-4", status: { name: "To Do" }, issueType: { name: "Test Execution" } }),
    ]);
    const report = await collectProjectStatus({ since, until, cfg: PROJECT_STATUS_DEFAULTS });
    const [project] = report.projects;
    expect(project.testing).toBe(2); // both OPK-1 and OPK-2 are "waiting for test"
    expect(project.testingTestExecutions).toBe(1);
    expect(project.testingTestExecutionIssues.map((i) => i.key)).toEqual(["OPK-1"]);
    expect(project.inProgressTestExecutionIssues.map((i) => i.key)).toEqual(["OPK-3"]);
    expect(project.pendingTestExecutionIssues.map((i) => i.key)).toEqual(["OPK-4"]);
  });

  it("respects the include-projects allowlist", async () => {
    findManyIssues.mockResolvedValue([
      issueRow({ issueKey: "OPK-1", project: { projectKey: "OPK" } }),
      issueRow({ issueKey: "CSE-1", project: { projectKey: "CSE" }, status: { name: "Done" } }),
    ]);
    const report = await collectProjectStatus({
      since,
      until,
      cfg: { ...PROJECT_STATUS_DEFAULTS, includeProjects: ["CSE"] },
    });
    expect(report.projects.map((p) => p.projectKey)).toEqual(["CSE"]);
  });
});
