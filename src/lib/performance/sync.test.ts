import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPrismaMock } from "@/test/harness";
import type { LiveJiraIssue } from "./jira";

/**
 * pruneHistory() used to bind the retention cutoff as a raw epoch-ms number
 * against `synced_at` (a Postgres `timestamp without time zone` column).
 * Postgres has no `timestamp < bigint` operator, so this failed with a 42883
 * error on every sync tick — caught upstream, so it never crashed a sync, but
 * retention pruning silently never ran. This pins the cutoff as a real Date.
 */

const db = createPrismaMock();
vi.mock("@/lib/db", () => ({ prisma: db.prisma, syncDb: () => db.prisma }));

const getSetting = vi.fn();
vi.mock("@/lib/settings", () => ({
  getSetting: (...args: unknown[]) => getSetting(...args),
  setSetting: vi.fn(),
}));

const fetchRawJqlPage = vi.fn();
const getJiraCreds = vi.fn();
const testJiraConnection = vi.fn();
vi.mock("./jira", () => ({
  fetchJiraStatuses: vi.fn().mockResolvedValue([]),
  fetchLiveIssues: vi.fn(),
  fetchRawJqlPage: (...args: unknown[]) => fetchRawJqlPage(...args),
  getJiraCreds: (...args: unknown[]) => getJiraCreds(...args),
  testJiraConnection: (...args: unknown[]) => testJiraConnection(...args),
}));

const runBackfillFromHistory = vi.fn();
vi.mock("@/lib/backfill", () => ({
  runBackfillFromHistory: (...args: unknown[]) => runBackfillFromHistory(...args),
}));

const {
  pruneHistory,
  JiraSyncAlreadyRunningError,
  startCustomJqlSyncRun,
  runCustomJqlSyncBatch,
  finishCustomJqlSyncRun,
} = await import("./sync");

beforeEach(() => {
  db.reset();
  getSetting.mockReset();
  fetchRawJqlPage.mockReset();
  getJiraCreds.mockReset().mockResolvedValue({ url: "https://x.atlassian.net", email: "a@b.com", token: "t" });
  testJiraConnection.mockReset().mockResolvedValue("me");
  runBackfillFromHistory.mockReset().mockResolvedValue({ issuesProcessed: 0 });
});

describe("pruneHistory", () => {
  it("binds the retention cutoff as a Date, not a raw epoch-ms number", async () => {
    getSetting.mockResolvedValue(30);
    db.on("$executeRaw", 2);

    await pruneHistory();

    const call = db.calls.find((c) => c.key === "$executeRaw");
    expect(call).toBeDefined();
    // Tagged-template call shape: [stringsArray, ...interpolatedValues] — the
    // cutoff is the first (only) interpolated value.
    const cutoff = call!.args[1];
    expect(cutoff).toBeInstanceOf(Date);
    expect(typeof cutoff).not.toBe("number");
  });

  it("returns the delete count from the query", async () => {
    getSetting.mockResolvedValue(30);
    db.on("$executeRaw", 7);

    await expect(pruneHistory()).resolves.toBe(7);
  });

  it("skips the query entirely when retention is disabled (0 or unset)", async () => {
    getSetting.mockResolvedValue(0);

    const result = await pruneHistory();

    expect(result).toBe(0);
    expect(db.calls.some((c) => c.key === "$executeRaw")).toBe(false);
  });
});

function fakeIssue(key: string): LiveJiraIssue {
  return {
    key,
    summary: null,
    created: null,
    updated: null,
    resolutiondate: null,
    issueTypeName: null,
    statusName: "Open",
    statusCategoryKey: null,
    priorityName: null,
    severityName: null,
    projectKey: null,
    assignee: null,
    reporter: null,
    tester: null,
    owner: null,
    engineer: null,
    storyPoints: null,
    storyPointEstimate: null,
    sprints: [],
    actualStart: null,
    actualEnd: null,
    dueDate: null,
    service: null,
    parentKey: null,
    parentSummary: null,
    parentType: null,
    labels: [],
    rawLinks: [],
  };
}

describe("startCustomJqlSyncRun", () => {
  it("creates a running row with mode custom and returns its id", async () => {
    db.on("jiraSyncRun.updateMany", { count: 0 });
    db.on("jiraSyncRun.create", { id: 42 });

    const result = await startCustomJqlSyncRun("project = X", 10);

    expect(result).toEqual({ runId: 42 });
    const createCall = db.calls.find((c) => c.key === "jiraSyncRun.create");
    const data = (createCall!.args[0] as { data: Record<string, unknown> }).data;
    expect(data.mode).toBe("custom");
    expect(data.status).toBe("running");
    expect(data.scope).toBe("manual:project = X");
  });

  it("throws JiraSyncAlreadyRunningError when another run holds the mutex", async () => {
    db.on("jiraSyncRun.updateMany", { count: 0 });
    db.on("jiraSyncRun.create", () => {
      throw new Error("unique constraint violation");
    });

    await expect(startCustomJqlSyncRun("project = X", null)).rejects.toBeInstanceOf(
      JiraSyncAlreadyRunningError
    );
  });
});

describe("runCustomJqlSyncBatch", () => {
  it("processes a batch, splits new/updated, and writes cumulative totals back to the run row", async () => {
    db.on(
      "jiraSyncRun.findUniqueOrThrow",
      { id: 1, summary: JSON.stringify({
        jql: "project = X", batchIndex: -1, totalProcessed: 0, newIssues: 0, updatedIssues: 0,
        expectedTotal: 10, errors: [],
      }) }
    );
    db.on("jiraTableHistory.groupBy", []); // no prior snapshot — this issue is "new"
    db.on("jiraTableHistory.createMany", { count: 1 });
    db.on("jiraIssueLink.findMany", []);
    db.on("jiraSyncRun.update", {});
    fetchRawJqlPage.mockResolvedValue({ issues: [fakeIssue("X-1")], nextPageToken: "cursor-2" });

    const result = await runCustomJqlSyncBatch({
      runId: 1, jql: "project = X", batchSize: 500, maxIssues: 10000, cursor: null, actorUserId: 7,
    });

    expect(result.done).toBe(false);
    expect(result.batchIndex).toBe(0);
    expect(result.batchProcessed).toBe(1);
    expect(result.batchNew).toBe(1);
    expect(result.batchUpdated).toBe(0);
    expect(result.totalProcessed).toBe(1);
    expect(result.newIssues).toBe(1);
    expect(result.nextCursor).toBe("cursor-2");
    expect(result.deletedIssues).toBe("skipped");
    expect(runBackfillFromHistory).toHaveBeenCalledWith(7, { issueKeys: ["X-1"] });

    const updateCall = db.calls.find((c) => c.key === "jiraSyncRun.update");
    const written = JSON.parse(
      (updateCall!.args[0] as { data: { summary: string } }).data.summary
    );
    expect(written.totalProcessed).toBe(1);
    expect(written.batchIndex).toBe(0);
  });

  it("marks done when Jira returns no next page token", async () => {
    db.on("jiraSyncRun.findUniqueOrThrow", { id: 1, summary: null });
    db.on("jiraTableHistory.groupBy", []);
    db.on("jiraTableHistory.createMany", { count: 1 });
    db.on("jiraIssueLink.findMany", []);
    db.on("jiraSyncRun.update", {});
    fetchRawJqlPage.mockResolvedValue({ issues: [fakeIssue("X-1")], nextPageToken: null });

    const result = await runCustomJqlSyncBatch({
      runId: 1, jql: "project = X", batchSize: 500, maxIssues: 10000, cursor: null, actorUserId: null,
    });

    expect(result.done).toBe(true);
    expect(result.nextCursor).toBeNull();
  });

  it("marks done when the page comes back empty, without touching the ingest pipeline", async () => {
    db.on("jiraSyncRun.findUniqueOrThrow", { id: 1, summary: null });
    db.on("jiraSyncRun.update", {});
    fetchRawJqlPage.mockResolvedValue({ issues: [], nextPageToken: "should-be-irrelevant" });

    const result = await runCustomJqlSyncBatch({
      runId: 1, jql: "project = X", batchSize: 500, maxIssues: 10000, cursor: "c", actorUserId: null,
    });

    expect(result.done).toBe(true);
    expect(result.batchProcessed).toBe(0);
    expect(runBackfillFromHistory).not.toHaveBeenCalled();
  });

  it("marks done once cumulative processed reaches maxIssues, even if Jira has more pages", async () => {
    db.on(
      "jiraSyncRun.findUniqueOrThrow",
      { id: 1, summary: JSON.stringify({
        jql: "project = X", batchIndex: 3, totalProcessed: 480, newIssues: 480, updatedIssues: 0,
        expectedTotal: 500, errors: [],
      }) }
    );
    db.on("jiraTableHistory.groupBy", []);
    db.on("jiraTableHistory.createMany", { count: 1 });
    db.on("jiraIssueLink.findMany", []);
    db.on("jiraSyncRun.update", {});
    fetchRawJqlPage.mockResolvedValue({ issues: [fakeIssue("X-500")], nextPageToken: "more-exists" });

    const result = await runCustomJqlSyncBatch({
      runId: 1, jql: "project = X", batchSize: 500, maxIssues: 481, cursor: "c", actorUserId: null,
    });

    expect(result.totalProcessed).toBe(481);
    expect(result.done).toBe(true);
  });

  it("records a fetch error and terminates the run instead of throwing", async () => {
    db.on("jiraSyncRun.findUniqueOrThrow", { id: 1, summary: null });
    db.on("jiraSyncRun.update", {});
    fetchRawJqlPage.mockRejectedValue(new Error("Jira search failed (400): bad jql"));

    const result = await runCustomJqlSyncBatch({
      runId: 1, jql: "not valid", batchSize: 500, maxIssues: 10000, cursor: null, actorUserId: null,
    });

    expect(result.done).toBe(true);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]).toContain("bad jql");
  });
});

describe("finishCustomJqlSyncRun", () => {
  it("marks the run row success/failed with a finish time", async () => {
    db.on("jiraSyncRun.update", {});

    await finishCustomJqlSyncRun(7, true);

    const call = db.calls.find((c) => c.key === "jiraSyncRun.update");
    const args = call!.args[0] as { where: { id: number }; data: { status: string; finishedAt: Date } };
    expect(args.where).toEqual({ id: 7 });
    expect(args.data.status).toBe("success");
    expect(args.data.finishedAt).toBeInstanceOf(Date);
  });
});
