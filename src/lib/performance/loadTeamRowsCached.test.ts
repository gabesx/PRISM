import { beforeEach, describe, expect, it, vi } from "vitest";
import { testCfg, testIssue, testJiraUser } from "./test-fixtures";

/**
 * Egress audit item 4: Team used to key its build `team_filtered_rows_v3`
 * (Confluence baked in) while export/leaderboard used the unversioned
 * `team_filtered_rows` for the same inputs — so the two families never
 * shared a build despite computing identical rows. loadTeamRowsCached is the
 * one function now behind all three; this proves same-input calls actually
 * share the underlying build instead of just looking like they should.
 */

const loadIssuesCached = vi.fn();
vi.mock("./issues", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./issues")>()),
  loadIssuesCached: (...args: unknown[]) => loadIssuesCached(...args),
}));
// Unique version per file load so leftover Redis `v1:…_v6:…` keys from other
// runs cannot satisfy these lookups (or force a rebuild on every call).
vi.mock("@/lib/settings", () => {
  const version = Date.now();
  return { getCacheVersion: async () => version };
});

const loadLeaveDatesByUserId = vi.fn();
vi.mock("./leave", () => ({
  loadLeaveDatesByUserId: (...args: unknown[]) => loadLeaveDatesByUserId(...args),
}));

const { loadTeamRowsCached } = await import("./team");

const cfg = testCfg();
const ALICE = testJiraUser({ id: 1, name: "Alice", role: "Engineer" });

const buildResult = {
  value: {
    issues: [testIssue({ issueKey: "AF-1", assigneeId: 1, statusName: "Done" })],
    mode: "jira_table_history" as const,
    latestCreatedDate: "2026-01-05",
  },
  refreshed: true,
  version: 1,
};

beforeEach(() => {
  loadIssuesCached.mockReset();
  loadIssuesCached.mockResolvedValue(buildResult);
  loadLeaveDatesByUserId.mockReset();
  loadLeaveDatesByUserId.mockResolvedValue(new Map());
});

describe("loadTeamRowsCached", () => {
  it("shares one build across two callers with identical inputs (Team vs export/leaderboard)", async () => {
    const args = { startDate: "2026-02-01", endDate: "2026-02-28", candidates: [ALICE] };

    const a = await loadTeamRowsCached(cfg, { ...args, refresh: true });
    const b = await loadTeamRowsCached(cfg, args);

    expect(loadIssuesCached).toHaveBeenCalledTimes(1);
    expect(b.refreshed).toBe(false); // second call is a cache hit
    expect(b.value.rows).toEqual(a.value.rows);
  });

  it("rebuilds when search/tribe/squad differ, even for the same window", async () => {
    const window = {
      startDate: "2026-03-01",
      endDate: "2026-03-31",
      candidates: [ALICE],
    };
    await loadTeamRowsCached(cfg, window);
    await loadTeamRowsCached(cfg, { ...window, search: "alice" });

    // Different outer cache keys — both miss and rebuild — but note the
    // *inner* loadIssuesCached read is still shared across them (that's
    // proven separately in loadIssuesCached.test.ts); this test only pins
    // that loadTeamRowsCached's own key includes the filters.
    expect(loadIssuesCached).toHaveBeenCalledTimes(2);
  });

  it("defaults search/tribe/squad to empty so an omitted filter matches an explicit empty one (leaderboard vs export/Team unfiltered)", async () => {
    await loadTeamRowsCached(cfg, {
      startDate: "2026-04-01",
      endDate: "2026-04-30",
      candidates: [ALICE],
      refresh: true,
    });
    await loadTeamRowsCached(cfg, {
      startDate: "2026-04-01",
      endDate: "2026-04-30",
      candidates: [ALICE],
      search: "",
      tribe: "",
      squad: "",
    });

    expect(loadIssuesCached).toHaveBeenCalledTimes(1);
  });

  it("applies loaded leave dates to expected SP and leave_days", async () => {
    loadLeaveDatesByUserId.mockResolvedValue(new Map([[1, ["2026-01-07"]]]));
    loadIssuesCached.mockResolvedValue({
      value: {
        issues: [
          testIssue({
            issueKey: "AF-1",
            assigneeId: 1,
            statusName: "Done",
            storyPoint: 40,
            estimatedStoryPoint: 40,
          }),
        ],
        mode: "jira_table_history" as const,
        latestCreatedDate: "2026-01-05",
      },
      refreshed: true,
      version: 1,
    });

    const { value } = await loadTeamRowsCached(cfg, {
      startDate: "2026-01-05",
      endDate: "2026-01-09",
      candidates: [ALICE],
      refresh: true,
    });

    expect(loadLeaveDatesByUserId).toHaveBeenCalledWith([1]);
    expect(value.rows[0].leave_days).toBe(1);
    expect(value.rows[0].expected_points).toBe(40);
  });
});
