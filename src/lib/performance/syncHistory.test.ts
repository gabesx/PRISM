import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPrismaMock } from "@/test/harness";

const db = createPrismaMock();
vi.mock("@/lib/db", () => ({ prisma: db.prisma }));

const {
  displaySyncScope,
  formatCustomJqlSyncSummary,
  formatGithubSyncSummary,
  formatJiraSyncSummary,
  inferSyncTrigger,
  loadRecentCustomJqlSyncHistory,
  loadRecentSyncHistory,
} = await import("./syncHistory");

beforeEach(() => {
  db.reset();
});

describe("inferSyncTrigger", () => {
  it("reads auto/manual prefixes", () => {
    expect(inferSyncTrigger("auto:weekly")).toBe("cron");
    expect(inferSyncTrigger("auto:updated >= 2026-09-01")).toBe("cron");
    expect(inferSyncTrigger("manual:acme-org")).toBe("manual");
    expect(inferSyncTrigger("manual:created >= 2026-01-01")).toBe("manual");
  });

  it("infers legacy Jira scopes from updated/created and mode", () => {
    expect(inferSyncTrigger("updated >= -3d", "jira", "incremental")).toBe("cron");
    expect(inferSyncTrigger("created >= 2026-08-24", "jira", "full")).toBe("manual");
    expect(inferSyncTrigger("acme-org", "github")).toBe("manual");
  });
});

describe("displaySyncScope", () => {
  it("strips the trigger prefix for display", () => {
    expect(displaySyncScope("auto:weekly")).toBe("weekly");
    expect(displaySyncScope("manual:created >= 2026-01-01")).toBe("created >= 2026-01-01");
    expect(displaySyncScope("updated >= 2026-09-01")).toBe("updated >= 2026-09-01");
  });
});

describe("formatJiraSyncSummary", () => {
  it("formats a successful sync result", () => {
    expect(
      formatJiraSyncSummary(
        JSON.stringify({
          mode: "incremental",
          issuesSynced: 12,
          usersUpserted: 2,
          rowsAppended: 8,
          rowsSkipped: 4,
          rowsPruned: 0,
          backfilledIssues: 0,
          statusesSynced: 1,
          truncated: false,
        })
      )
    ).toBe("12 issues · 8 snapshots · 4 unchanged · 2 users · 1 status");
  });

  it("marks truncated runs", () => {
    expect(
      formatJiraSyncSummary(JSON.stringify({ issuesSynced: 1, rowsAppended: 1, truncated: true }))
    ).toContain("truncated");
  });

  it("returns null for empty or invalid JSON", () => {
    expect(formatJiraSyncSummary(null)).toBeNull();
    expect(formatJiraSyncSummary("not-json")).toBeNull();
    expect(formatJiraSyncSummary("{}")).toBeNull();
  });
});

describe("formatGithubSyncSummary", () => {
  it("formats PR and metadata counts", () => {
    expect(
      formatGithubSyncSummary(
        JSON.stringify({
          repos: 3,
          prs: 5,
          commits: 10,
          issues: 0,
          comments: 2,
          events_persisted: 17,
        })
      )
    ).toBe("5 PRs · 10 commits · 0 issues · 2 comments · 3 repos · 17 saved");
  });

  it("returns null for empty or invalid JSON", () => {
    expect(formatGithubSyncSummary(null)).toBeNull();
    expect(formatGithubSyncSummary("[]")).toBeNull();
  });
});

describe("formatCustomJqlSyncSummary", () => {
  it("formats processed/new/updated counts", () => {
    expect(
      formatCustomJqlSyncSummary(
        JSON.stringify({ totalProcessed: 50, newIssues: 5, updatedIssues: 45, errors: [] })
      )
    ).toBe("50 processed · 5 new · 45 updated");
  });

  it("appends an error count when present", () => {
    expect(
      formatCustomJqlSyncSummary(
        JSON.stringify({ totalProcessed: 1, newIssues: 0, updatedIssues: 0, errors: ["boom"] })
      )
    ).toBe("1 processed · 0 new · 0 updated · 1 error");
  });

  it("returns null for empty or invalid JSON", () => {
    expect(formatCustomJqlSyncSummary(null)).toBeNull();
    expect(formatCustomJqlSyncSummary("not-json")).toBeNull();
  });
});

describe("loadRecentSyncHistory", () => {
  it("excludes custom-JQL runs from the Jira sync history query", async () => {
    db.on("jiraSyncRun.findMany", []);
    db.on("scmSyncRun.findMany", []);

    await loadRecentSyncHistory();

    const call = db.calls.find((c) => c.key === "jiraSyncRun.findMany");
    const args = call!.args[0] as { where?: { mode?: unknown } };
    expect(args.where).toEqual({ mode: { not: "custom" } });
  });
});

describe("loadRecentCustomJqlSyncHistory", () => {
  it("queries only mode: custom runs and always labels them manual", async () => {
    db.on("jiraSyncRun.findMany", [
      {
        id: 1,
        mode: "custom",
        scope: "manual:project = X",
        status: "success",
        startedAt: new Date("2026-09-16T00:00:00Z"),
        finishedAt: new Date("2026-09-16T00:01:00Z"),
        summary: JSON.stringify({ totalProcessed: 4, newIssues: 0, updatedIssues: 4, errors: [] }),
        error: null,
      },
    ]);

    const rows = await loadRecentCustomJqlSyncHistory();

    const call = db.calls.find((c) => c.key === "jiraSyncRun.findMany");
    const args = call!.args[0] as { where?: { mode?: unknown } };
    expect(args.where).toEqual({ mode: "custom" });
    expect(rows).toHaveLength(1);
    expect(rows[0].trigger).toBe("manual");
    expect(rows[0].scope).toBe("project = X");
    expect(rows[0].summaryLine).toBe("4 processed · 0 new · 4 updated");
  });
});
