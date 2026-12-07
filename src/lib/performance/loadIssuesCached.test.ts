import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPrismaMock } from "@/test/harness";
import { testCfg } from "./test-fixtures";

/**
 * The shared issues_raw cache layer (egress audit F1): every route reading
 * the full issue set for a `(start, end)` window is meant to share one
 * Postgres read instead of each rebuilding it under its own cache key. These
 * tests exercise `loadIssuesCached` directly against the star-schema (database
 * mode) read path, the simplest one, and count the underlying query to prove
 * sharing actually happens rather than just trusting the key string.
 */

const db = createPrismaMock();
vi.mock("@/lib/db", () => ({ prisma: db.prisma, syncDb: () => db.prisma }));
vi.mock("@/lib/settings", () => ({ getCacheVersion: async () => 1 }));

const { loadIssuesCached } = await import("./issues");

const cfg = testCfg({ useJiraTableHistory: false, useJiraLiveJql: false });

const issueRow = (over: Record<string, unknown> = {}) => ({
  id: 1,
  issueKey: "AF-1",
  summary: "Checkout throws on empty cart",
  createdDate: new Date("2026-07-10T03:00:00Z"),
  updatedDate: new Date("2026-07-11T03:00:00Z"),
  resolutionDate: null,
  status: { name: "In Progress", statusCategory: "indeterminate", jiraReferenceId: "3" },
  issueType: { name: "Bug" },
  priority: { name: "High" },
  severity: { name: "Major" },
  project: { projectKey: "AF" },
  service: { name: "checkout" },
  assignee: { name: "Bob" },
  engineer: null,
  tester: null,
  owner: null,
  reporter: { name: "Alice" },
  assigneeId: 2,
  testerId: null,
  storyPoint: 3,
  estimatedStoryPoint: 3,
  sprintCount: 1,
  inProgressDurationSeconds: null,
  parentKey: null,
  parentSummary: null,
  parentType: null,
  labels: null,
  ...over,
});

const readCount = () => db.callKeys().filter((k) => k === "jiraIssue.findMany").length;

beforeEach(() => {
  db.reset();
  db.on("jiraUser.findMany", []);
  db.on("jiraStatus.findMany", []);
  db.on("jiraIssue.findMany", [issueRow()]);
  db.on("jiraIssue.aggregate", { _max: { createdDate: null } });
});

// `cached()`'s L1 memory map is a module-level singleton that outlives any
// one `it()` block, so every test below uses a window no other test in this
// file touches — reusing a window would silently read as "shared" because a
// prior test already populated it, not because this call did the sharing.
describe("loadIssuesCached", () => {
  it("shares one Postgres read across two callers of the same window", async () => {
    const a = await loadIssuesCached(cfg, "2026-01-01", "2026-01-31");
    const b = await loadIssuesCached(cfg, "2026-01-01", "2026-01-31");

    expect(readCount()).toBe(1);
    expect(a.refreshed).toBe(true);
    expect(b.refreshed).toBe(false);
    expect(b.value.issues).toEqual(a.value.issues);
  });

  it("rebuilds for a different window instead of reusing another window's entry", async () => {
    await loadIssuesCached(cfg, "2026-02-01", "2026-02-28");
    await loadIssuesCached(cfg, "2026-03-01", "2026-03-31");

    expect(readCount()).toBe(2);
  });

  it("honors an explicit refresh even when the window is unchanged", async () => {
    await loadIssuesCached(cfg, "2026-04-01", "2026-04-30");
    const refreshed = await loadIssuesCached(cfg, "2026-04-01", "2026-04-30", true);

    expect(readCount()).toBe(2);
    expect(refreshed.refreshed).toBe(true);
  });
});
