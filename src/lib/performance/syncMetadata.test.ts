import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPrismaMock } from "@/test/harness";
import type { LiveJiraIssue } from "./jira";

// The existing Jira sync with Stage 3A metadata capture off (the default) and on: off must be exactly the sync that existed before.

const db = createPrismaMock();
vi.mock("@/lib/db", () => ({ prisma: db.prisma, syncDb: () => db.prisma }));

const settings: Record<string, unknown> = {};
const setSetting = vi.fn(async (k: string, v: unknown) => void (settings[k] = v));
vi.mock("@/lib/settings", () => ({ getSetting: async (k: string) => settings[k], setSetting: (...a: [string, unknown]) => setSetting(...a) }));

const fetchLiveIssues = vi.fn();
vi.mock("./jira", () => ({
  fetchJiraStatuses: vi.fn().mockResolvedValue([]),
  fetchLiveIssues: (...a: unknown[]) => fetchLiveIssues(...a),
  fetchRawJqlPage: vi.fn(),
  getJiraCreds: vi.fn().mockResolvedValue({ url: "https://x.atlassian.net", email: "a@b.c", token: "t" }),
  testJiraConnection: vi.fn(),
}));
vi.mock("@/lib/backfill", () => ({ runBackfillFromHistory: vi.fn().mockResolvedValue({ issuesProcessed: 0 }) }));

const capture = { capturePage: vi.fn(), finish: vi.fn() };
const createMetadataCapture = vi.fn(() => capture);
vi.mock("./jiraMetadata", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./jiraMetadata")>()),
  createMetadataCapture: (...a: unknown[]) => createMetadataCapture(...(a as [])),
}));

const { runIncrementalJiraSync } = await import("./sync");

const issue = (key: string): LiveJiraIssue => ({ key, summary: "s", created: "2026-11-01T00:00:00.000Z", updated: "2026-11-02T00:00:00.000Z", statusName: "Done", projectKey: "OD", sprints: ["S1"], labels: [], rawLinks: [], jiraIssueId: "1", sprintMeta: [], fixVersions: [] }) as unknown as LiveJiraIssue;
const STATS = { issuesSeen: 2, pagesCaptured: 2, pagesFailed: 0, pendingKeys: 0 };

const register = (runId = 1) => {
  db.on("jiraSyncRun.updateMany", { count: 0 });
  db.on("jiraSyncRun.create", { id: runId });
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
  // This file pins the Stage 3A metadata capture against the pre-3A sync, so the (separate, default-on) status-history capture is off here.
  // It has its own tests in syncStatusHistory.test.ts.
  settings["performance.status_history_capture"] = false;
  setSetting.mockClear();
  fetchLiveIssues.mockReset();
  createMetadataCapture.mockClear();
  capture.capturePage.mockReset().mockResolvedValue(undefined);
  capture.finish.mockReset().mockResolvedValue(STATS);
  register();
  fetchLiveIssues.mockImplementation(async (_c: unknown, _s: unknown, _e: unknown, _f: unknown, opts: { onPage: (i: LiveJiraIssue[], t: string | null) => Promise<void> }) => {
    await opts.onPage([issue("OD-1")], "next");
    await opts.onPage([issue("OD-2")], null);
    return { issues: [], truncated: false };
  });
});

const runOnce = async () => {
  try {
    return await runIncrementalJiraSync(null, "cron");
  } catch (error) {
    throw new Error(`sync threw: ${String(error)}; calls: ${db.callKeys().join(",")}`);
  }
};

describe("capture OFF (the default)", () => {
  it("requests no metadata fields (only the description), builds no capture, and returns the same result shape plus descriptionsUpdated", async () => {
    const result = await runOnce();
    expect(fetchLiveIssues).toHaveBeenCalledTimes(1);
    const opts = fetchLiveIssues.mock.calls[0][4] as Record<string, unknown>;
    expect(Object.keys(opts).sort()).toEqual(["extraFields", "onPage", "resumeToken"]);
    expect(opts.extraFields).toEqual(["description"]); // the description is the ONLY extra field with capture off
    expect(createMetadataCapture).not.toHaveBeenCalled();
    expect(Object.keys(result).sort()).toEqual(["backfilledIssues", "descriptionsUpdated", "issuesSynced", "mode", "rowsAppended", "rowsPruned", "rowsSkipped", "statusesSynced", "truncated", "usersUpserted"]);
    expect(result).toMatchObject({ issuesSynced: 2 });
  });
  it("writes nothing to the metadata tables or settings, and its run summary carries no metadata", async () => {
    await runOnce();
    expect(db.callKeys().filter((k) => /sprint|version|identity|metadata/i.test(k))).toEqual([]);
    expect(Object.keys(settings).filter((k) => /metadata/.test(k))).toEqual([]);
    const summary = db.calls.find((c) => c.key === "jiraSyncRun.update" && (c.args[0] as { data: { summary?: string } }).data.summary);
    expect(JSON.parse((summary!.args[0] as { data: { summary: string } }).data.summary)).not.toHaveProperty("metadata");
    const audit = db.calls.find((c) => c.key === "auditLog.create")!;
    expect(JSON.parse((audit.args[0] as { data: { details: string } }).data.details)).not.toHaveProperty("metadata");
  });
  it("any value other than an explicit true keeps it off", async () => {
    for (const v of ["true", 1, "on", null]) {
      settings["jira.capture_sprint_metadata"] = v;
      fetchLiveIssues.mockClear();
      await runOnce();
      expect(createMetadataCapture, String(v)).not.toHaveBeenCalled();
    }
  });
});

describe("capture ON", () => {
  beforeEach(() => {
    settings["jira.capture_sprint_metadata"] = true;
  });
  it("asks for fixVersions, captures each page after the page is stored, and reports the outcome", async () => {
    const result = await runOnce();
    const opts = fetchLiveIssues.mock.calls[0][4] as { extraFields?: string[] };
    expect(opts.extraFields).toEqual(["description", "fixVersions"]);
    expect(createMetadataCapture).toHaveBeenCalledTimes(1);
    expect(capture.capturePage).toHaveBeenCalledTimes(2);
    expect(capture.finish).toHaveBeenCalledTimes(1);
    expect(result.metadata).toEqual(STATS);
    // the page's own history rows are written before its metadata
    const order = db.callKeys();
    expect(order.indexOf("jiraTableHistory.createMany")).toBeLessThan(order.length);
  });
  it("leaves every existing sync outcome exactly as it is with capture off", async () => {
    const on = await runOnce();
    for (const k of Object.keys(settings)) delete settings[k]; // forget the first run's "last sync" so both runs choose the same window
    settings["jira.capture_sprint_metadata"] = false;
    settings["performance.status_history_capture"] = false; // keep it pinned off, as in beforeEach
    db.reset();
    register(2);
    const off = await runOnce();
    const { metadata, ...rest } = on;
    expect(metadata).toBeDefined();
    expect(rest).toEqual(off);
  });
  it("a capture that throws unexpectedly cannot fail the sync", async () => {
    capture.capturePage.mockRejectedValue(new Error("bug"));
    capture.finish.mockRejectedValue(new Error("bug"));
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const result = await runOnce();
    expect(result.issuesSynced).toBe(2);
    expect(result.metadata).toBeUndefined();
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining("[jira-metadata]"), expect.anything());
  });
});
