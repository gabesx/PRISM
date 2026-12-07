import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPrismaMock } from "@/test/harness";
import type { LiveJiraIssue } from "./jira";

// The wiring of status-history capture into the regular Jira sync (the capture itself is covered in statusHistoryCapture.test.ts).

const db = createPrismaMock();
vi.mock("@/lib/db", () => ({ prisma: db.prisma, syncDb: () => db.prisma }));
const settings: Record<string, unknown> = {};
vi.mock("@/lib/settings", () => ({ getSetting: async (k: string) => settings[k], setSetting: vi.fn(async (k: string, v: unknown) => void (settings[k] = v)) }));
const fetchLiveIssues = vi.fn();
vi.mock("./jira", () => ({
  fetchJiraStatuses: vi.fn().mockResolvedValue([]),
  fetchLiveIssues: (...a: unknown[]) => fetchLiveIssues(...a),
  fetchRawJqlPage: vi.fn(),
  getJiraCreds: vi.fn().mockResolvedValue({ url: "https://x.atlassian.net", email: "a@b.c", token: "t" }),
  testJiraConnection: vi.fn(),
}));
vi.mock("@/lib/backfill", () => ({ runBackfillFromHistory: vi.fn().mockResolvedValue({ issuesProcessed: 0 }) }));
const captureStatusHistory = vi.fn();
vi.mock("./statusHistoryCapture", async (importOriginal) => ({ ...(await importOriginal<typeof import("./statusHistoryCapture")>()), captureStatusHistory: (...a: unknown[]) => captureStatusHistory(...a) }));
const PENDING = "performance.status_history_pending";
const { runIncrementalJiraSync } = await import("./sync");
const { emptyCaptureSummary } = await import("./statusHistoryCapture");

const issue = (key: string, id: string | null): LiveJiraIssue => ({ key, summary: "s", created: "2026-11-01T00:00:00.000Z", updated: "2026-11-02T00:00:00.000+0700", statusName: "Done", projectKey: "OD", sprints: [], labels: [], rawLinks: [], jiraIssueId: id, sprintMeta: [], fixVersions: [] }) as unknown as LiveJiraIssue;

const registerDb = () => {
  db.on("jiraSyncRun.updateMany", { count: 0 });
  db.on("jiraSyncRun.create", { id: 1 });
  db.on("jiraSyncRun.update", {});
  db.on("jiraUser.upsert", {});
  db.on("jiraTableHistory.createMany", { count: 1 });
  db.on("jiraTableHistory.groupBy", []);
  db.on("$queryRaw", []);
  db.on("auditLog.create", {});
  db.on("jiraIssueLink.findMany", []);
};

beforeEach(() => {
  db.reset();
  for (const k of Object.keys(settings)) delete settings[k];
  captureStatusHistory.mockReset().mockResolvedValue({ ...emptyCaptureSummary(), candidates: 1, read: 1, complete: 1 });
  db.on("jiraSyncRun.updateMany", { count: 0 });
  db.on("jiraSyncRun.create", { id: 1 });
  db.on("jiraSyncRun.update", {});
  db.on("jiraUser.upsert", {});
  db.on("jiraTableHistory.createMany", { count: 1 });
  db.on("jiraTableHistory.groupBy", []);
  db.on("$queryRaw", []);
  db.on("auditLog.create", {});
  db.on("jiraIssueLink.findMany", []);
  fetchLiveIssues.mockReset().mockImplementation(async (_c: unknown, _s: unknown, _e: unknown, _f: unknown, opts: { onPage: (i: LiveJiraIssue[], t: string | null) => Promise<void> }) => {
    await opts.onPage([issue("OD-1", "101"), issue("OD-2", null)], "next");
    await opts.onPage([issue("OD-3", "103")], null);
    return { issues: [], truncated: false };
  });
});

describe("status-history capture inside the regular sync", () => {
  it("runs once per page, with that page's issues that have a Jira id, and one shared budget", async () => {
    const result = await runIncrementalJiraSync(null, "cron");
    expect(captureStatusHistory).toHaveBeenCalledTimes(2);
    const [, first, budget1] = captureStatusHistory.mock.calls[0] as [unknown, { issueKey: string; jiraIssueId: string; updated: string }[], object];
    const [, second, budget2] = captureStatusHistory.mock.calls[1] as [unknown, { issueKey: string }[], object];
    expect(first.map((c) => c.issueKey)).toEqual(["OD-1"]); // OD-2 has no id: nothing to key its history on
    expect(first[0]).toMatchObject({ jiraIssueId: "101", updated: "2026-11-02T00:00:00.000+0700" });
    expect(second.map((c) => c.issueKey)).toEqual(["OD-3"]);
    expect(budget1).toBe(budget2); // the same object: pages draw one request/time budget down
    expect(result.statusHistory).toMatchObject({ read: 2, complete: 2 });
  });

  it("puts its counts in the audit log and the run summary", async () => {
    await runIncrementalJiraSync(null, "cron");
    const audit = db.calls.find((c) => c.key === "auditLog.create")!;
    expect(JSON.parse((audit.args[0] as { data: { details: string } }).data.details)).toHaveProperty("statusHistory.read", 2);
  });

  it("a capture that fails (even by throwing) never fails the sync or its checkpoint", async () => {
    captureStatusHistory.mockRejectedValue(new Error("unexpected"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const result = await runIncrementalJiraSync(null, "cron");
    expect(result.issuesSynced).toBe(3);
    warn.mockRestore();
  });

  it("switched off with performance.status_history_capture = false: never called, no statusHistory in the result", async () => {
    settings["performance.status_history_capture"] = false;
    const result = await runIncrementalJiraSync(null, "cron");
    expect(captureStatusHistory).not.toHaveBeenCalled();
    expect(result).not.toHaveProperty("statusHistory");
  });
});

describe("retry queue across syncs (the budget-exhaustion guarantee)", () => {
  type Cand = { jiraIssueId: string; issueKey: string };
  const pendingOf = (ids: string[], failed = false) => ids.map((id) => ({ jiraIssueId: id, issueKey: `OD-${id}`, projectKey: "OD", updated: "2026-11-02T00:00:00.000+0700", failed }));

  it("issues a run could not finish are queued; the next run retries them first-class even though Jira no longer returns them", async () => {
    // Run 1: the budget runs out; OD-1 is read, OD-3 is deferred.
    captureStatusHistory.mockReset().mockImplementation(async (_c: unknown, cands: Cand[]) => ({ ...emptyCaptureSummary(), candidates: cands.length, pending: cands.map((c) => ({ ...c, projectKey: "OD", updated: null, failed: false })).filter((c) => c.issueKey === "OD-3") }));
    const r1 = await runIncrementalJiraSync(null, "cron");
    expect((settings[PENDING] as { issueKey: string }[]).map((e) => e.issueKey)).toEqual(["OD-3"]);
    expect(r1.statusHistory).toMatchObject({ queued: 1, abandoned: 0 });
    expect(r1.statusHistory).not.toHaveProperty("pending"); // the queue itself never goes into the run summary

    // Run 2: Jira returns NOTHING new (the issue was not touched), yet the queued issue is read and the queue empties.
    fetchLiveIssues.mockReset().mockImplementation(async () => ({ issues: [], truncated: false }));
    delete settings["performance.last_sync_at"];
    captureStatusHistory.mockReset().mockImplementation(async (_c: unknown, cands: Cand[]) => ({ ...emptyCaptureSummary(), candidates: cands.length, read: cands.length, complete: cands.length }));
    db.reset();
    registerDb();
    const r2 = await runIncrementalJiraSync(null, "cron");
    expect(captureStatusHistory).toHaveBeenCalledTimes(1);
    expect((captureStatusHistory.mock.calls[0][1] as Cand[]).map((c) => c.issueKey)).toEqual(["OD-3"]);
    expect(settings[PENDING]).toEqual([]);
    expect(r2.statusHistory).toMatchObject({ read: 1, complete: 1, queued: 0 });
  });

  it("an issue already attempted by this run's pages is not retried a second time in the same run", async () => {
    settings[PENDING] = [{ ...pendingOf(["101"])[0], attempts: 1 }, { ...pendingOf(["777"])[0], attempts: 0 }];
    captureStatusHistory.mockClear();
    await runIncrementalJiraSync(null, "cron");
    const drainCall = captureStatusHistory.mock.calls[captureStatusHistory.mock.calls.length - 1][1] as Cand[];
    expect(drainCall.map((c) => c.jiraIssueId)).toEqual(["777"]); // 101 was a page issue (OD-1)
  });

  it("gives up on an issue after repeated failed reads, and reports it as abandoned", async () => {
    settings[PENDING] = [{ ...pendingOf(["777"], true)[0], attempts: 4 }];
    fetchLiveIssues.mockReset().mockImplementation(async () => ({ issues: [], truncated: false }));
    captureStatusHistory.mockReset().mockImplementation(async (_c: unknown, cands: Cand[]) => ({ ...emptyCaptureSummary(), candidates: cands.length, pending: cands.map((c) => ({ ...c, projectKey: "OD", updated: null, failed: true })) }));
    const r = await runIncrementalJiraSync(null, "cron");
    expect(settings[PENDING]).toEqual([]);
    expect(r.statusHistory).toMatchObject({ queued: 0, abandoned: 1 });
  });

  it("when capture is off the queue is neither read nor written", async () => {
    settings["performance.status_history_capture"] = false;
    settings[PENDING] = [{ ...pendingOf(["777"])[0], attempts: 0 }];
    await runIncrementalJiraSync(null, "cron");
    expect(captureStatusHistory).not.toHaveBeenCalled();
    expect((settings[PENDING] as unknown[]).length).toBe(1);
  });
});
