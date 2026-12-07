import { beforeEach, describe, expect, it, vi } from "vitest";
import { testCfg, testIssue, testJiraUser } from "@/lib/performance/test-fixtures";

const loadLeaveDatesByUserId = vi.fn();
vi.mock("@/lib/performance/leave", () => ({
  loadLeaveDatesByUserId: (...args: unknown[]) => loadLeaveDatesByUserId(...args),
}));

const { computeSquadPeerContext } = await import("@/lib/performance/personPage");

const cfg = testCfg();

const target = testJiraUser({ id: 1, name: "Target", squad: "Alpha" });
const peerA = testJiraUser({ id: 2, name: "PeerA", squad: "Alpha" }); // completion_rate 1.0, completed_point 10
const peerB = testJiraUser({ id: 3, name: "PeerB", squad: "Alpha" }); // completion_rate 0, completed_point 0
const otherSquad = testJiraUser({ id: 4, name: "Other", squad: "Beta" });

const issues = [
  testIssue({ issueKey: "AF-1", assigneeId: 1, statusName: "Done", storyPoint: 10 }),
  testIssue({ issueKey: "AF-2", assigneeId: 1, statusName: "In Progress", storyPoint: 10 }),
  testIssue({ issueKey: "AF-3", assigneeId: 2, statusName: "Done", storyPoint: 10 }),
  testIssue({ issueKey: "AF-4", assigneeId: 3, statusName: "In Progress", storyPoint: 20 }),
  testIssue({ issueKey: "AF-5", assigneeId: 4, statusName: "Done", storyPoint: 10 }),
];

const baseArgs = {
  cfg,
  target,
  scoped: issues,
  jiraUsers: [target, peerA, peerB, otherSquad],
  divisionOf: new Map<number, string>(),
  startDate: "2026-01-05",
  endDate: "2026-01-16",
};

describe("computeSquadPeerContext", () => {
  beforeEach(() => {
    loadLeaveDatesByUserId.mockReset();
    loadLeaveDatesByUserId.mockResolvedValue(new Map());
  });

  it("returns null when the target has no squad", async () => {
    expect(
      await computeSquadPeerContext({ ...baseArgs, target: { ...target, squad: null }, visibleIds: null })
    ).toBeNull();
  });

  it("returns null when there are no in-scope squadmates", async () => {
    // Only the target is visible — nobody to compare against.
    expect(await computeSquadPeerContext({ ...baseArgs, visibleIds: [1] })).toBeNull();
  });

  it("excludes other squads and computes the median over in-scope squadmates", async () => {
    const peer = await computeSquadPeerContext({ ...baseArgs, visibleIds: null });
    expect(peer).toEqual({
      squad: "Alpha",
      member_count: 2,
      completion_rate: { mine: 0.5, squad_median: 0.5 }, // median(1.0, 0) = 0.5
      completed_point: { mine: 10, squad_median: 5 }, // median(10, 0) = 5
    });
  });

  it("excludes squadmates outside the viewer's visibility scope from the median", async () => {
    // peerB (id 3) is out of scope — only peerA (completion_rate 1.0) counts.
    const peer = await computeSquadPeerContext({ ...baseArgs, visibleIds: [1, 2] });
    expect(peer).toEqual({
      squad: "Alpha",
      member_count: 1,
      completion_rate: { mine: 0.5, squad_median: 1 },
      completed_point: { mine: 10, squad_median: 10 },
    });
  });

  it("is null when the target's own visibility-scope id list omits everyone but itself, even with squadmates in the roster", async () => {
    expect(await computeSquadPeerContext({ ...baseArgs, visibleIds: [] })).toBeNull();
  });

  it("loads leave for every user in the squad build, not only the target", async () => {
    await computeSquadPeerContext({ ...baseArgs, visibleIds: null });
    expect(loadLeaveDatesByUserId).toHaveBeenCalledWith(expect.arrayContaining([1, 2, 3]));
    const ids = loadLeaveDatesByUserId.mock.calls[0][0] as number[];
    expect(ids).not.toEqual([1]);
  });
});
