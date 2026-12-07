import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { testCfg, testIssue, testJiraUser, testRoster, testUser } from "@/lib/performance/test-fixtures";
import type { ActorContext } from "@/lib/performance/actor";

/** Previous-period comparison: opt-in, same filters, same visibility scope, admin-only fields stripped. */
const loadIssuesCached = vi.fn();
vi.mock("@/lib/performance/issues", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/performance/issues")>()),
  loadIssuesCached: (...a: unknown[]) => loadIssuesCached(...a),
}));
vi.mock("@/lib/performance/leave", () => ({ loadLeaveDatesByUserId: async () => new Map() }));
// A version unique to this file load, so no leftover shared-cache entry can answer these reads.
vi.mock("@/lib/settings", () => {
  const version = Date.now() + 11;
  return { getSetting: async () => null, getCacheVersion: async () => version };
});

let actorContext: ActorContext;
vi.mock("@/lib/performance/actor", () => ({ loadActorContext: async () => actorContext }));
const currentUser = vi.fn();
vi.mock("@/lib/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth")>()),
  getCurrentUser: () => currentUser(),
}));

const team = await import("./route");

const ALICE = testJiraUser({ id: 1, name: "Alice", role: "Engineer", squad: "Red", tribe: "T1" });
const BOB = testJiraUser({ id: 2, name: "Bob", role: "Engineer", squad: "Blue", tribe: "T2" });
const issues = [
  testIssue({ issueKey: "AF-1", assigneeId: 1, assigneeName: "Alice", statusName: "Done", storyPoint: 5 }),
  testIssue({ issueKey: "AF-2", assigneeId: 2, assigneeName: "Bob", statusName: "Done", storyPoint: 8 }),
];
const actorWith = (visibleIds: number[] | null): ActorContext => ({
  cfg: testCfg({ cacheMinutesTeam: 240 }),
  jiraUsers: [ALICE, BOB],
  roster: testRoster({ 1: "Backend", 2: "Backend" }),
  visibleIds,
});

beforeEach(() => {
  loadIssuesCached.mockReset();
  loadIssuesCached.mockResolvedValue({
    value: { issues, mode: "jira_table_history" as const, latestCreatedDate: "2026-02-20" },
    refreshed: true,
    version: 1,
  });
  currentUser.mockReset();
  currentUser.mockResolvedValue(testUser({ role: "admin" }));
  actorContext = actorWith(null);
});

const get = async (extra: string) =>
  (await team.GET(new NextRequest(`http://localhost/api/performance?start_date=2026-03-11&end_date=2026-03-20${extra}`))).json();

describe("previous-period comparison", () => {
  it("is absent unless asked for", async () => {
    expect((await get("")).comparison).toBeNull();
  });

  it("covers the same number of days ending the day before the range starts", async () => {
    const body = await get("&compare=previous");
    expect(body.comparison.start_date).toBe("2026-03-01");
    expect(body.comparison.end_date).toBe("2026-03-10");
    expect(body.comparison.deltas.total_completed_point).toMatchObject({ previous: expect.any(Number), change: expect.any(Number) });
    expect(body.comparison.deltas.avg_score).toBeDefined();
  });

  it("never includes admin-only deltas for a non-admin", async () => {
    currentUser.mockResolvedValue(testUser({ id: 5, role: "manager" }));
    const body = await get("&compare=previous");
    expect(Object.keys(body.comparison.deltas)).not.toContain("avg_score");
    expect(Object.keys(body.comparison.deltas)).not.toContain("avg_carry_over_rate");
  });

  it("is computed over the scoped people only", async () => {
    currentUser.mockResolvedValue(testUser({ id: 5, role: "manager" }));
    actorContext = actorWith([1]);
    const body = await get("&compare=previous");
    expect(body.comparison.member_count).toBe(1);
  });
});
