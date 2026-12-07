import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { testCfg, testIssue, testJiraUser, testRoster, testUser } from "@/lib/performance/test-fixtures";
import type { ActorContext } from "@/lib/performance/actor";

/**
 * The team build is cached once per (window, filters) and shared by Team,
 * Leaderboard and Export, so it holds EVERY person. Visibility (§2.4) is applied
 * per request, after the cache read. These tests warm the shared cache as one
 * actor and read it as another, in both directions, and check that nobody sees a
 * row the cache happens to hold but their scope does not allow.
 */

const loadIssuesCached = vi.fn();
vi.mock("@/lib/performance/issues", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/performance/issues")>()),
  loadIssuesCached: (...a: unknown[]) => loadIssuesCached(...a),
}));
vi.mock("@/lib/performance/leave", () => ({ loadLeaveDatesByUserId: async () => new Map() }));
// A version unique to this file load, so no leftover shared-cache entry can answer these reads.
vi.mock("@/lib/settings", () => {
  const version = Date.now() + 7;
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
const leaderboard = await import("./leaderboard/route");
const exporter = await import("./export/route");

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

let window = 0;
beforeEach(() => {
  // a fresh date window per test = a cold shared cache per test
  window += 1;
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

const withWindow = (path: string) => {
  const start = `2026-0${(window % 9) + 1}-01`;
  const end = `2026-0${(window % 9) + 1}-28`;
  return new NextRequest(`http://localhost/api/performance${path}?start_date=${start}&end_date=${end}`);
};
const teamAt = async () => ((await (await team.GET(withWindow(""))).json()).data as { name: string }[]).map((r) => r.name).sort();
const boardAt = async () => JSON.stringify(await (await leaderboard.GET(withWindow("/leaderboard"))).json());
const csvAt = async () => await (await exporter.GET(withWindow("/export"))).text();

describe("a warm shared cache never widens a scoped actor's view", () => {
  it("Team: an admin warms the cache, then a scoped manager sees only their own people", async () => {
    expect(await teamAt()).toEqual(["Alice", "Bob"]);
    currentUser.mockResolvedValue(testUser({ id: 5, role: "manager" }));
    actorContext = actorWith([1]);
    expect(await teamAt()).toEqual(["Alice"]);
    expect(loadIssuesCached).toHaveBeenCalledTimes(1); // the second read really was a cache hit
  });

  it("Team: a scoped manager warms the cache first, and an admin still gets everyone", async () => {
    currentUser.mockResolvedValue(testUser({ id: 5, role: "manager" }));
    actorContext = actorWith([1]);
    expect(await teamAt()).toEqual(["Alice"]);
    currentUser.mockResolvedValue(testUser({ role: "admin" }));
    actorContext = actorWith(null);
    expect(await teamAt()).toEqual(["Alice", "Bob"]);
  });

  it("Team: totals, rollups and filters are computed over the scoped rows only", async () => {
    await team.GET(withWindow("")); // warm as admin
    currentUser.mockResolvedValue(testUser({ id: 5, role: "manager" }));
    actorContext = actorWith([1]);
    const body = await (await team.GET(withWindow(""))).json();
    const text = JSON.stringify(body);
    expect(text).not.toContain("Bob");
    expect(body.rollups.squads).toHaveLength(1);
    expect(body.rollups.tribes).toHaveLength(1);
    expect(JSON.stringify(body.rollups)).toContain("Red");
    expect(JSON.stringify(body.rollups)).not.toMatch(/Blue|T2/);
    expect(body.data).toHaveLength(1);
  });

  it("Team: an empty scope sees nobody, even with the cache holding everyone", async () => {
    await team.GET(withWindow(""));
    currentUser.mockResolvedValue(testUser({ id: 5, role: "manager" }));
    actorContext = actorWith([]);
    expect(await teamAt()).toEqual([]);
  });

  it("Leaderboard and Export share that build and apply the same scope", async () => {
    await team.GET(withWindow("")); // admin warms the shared build
    currentUser.mockResolvedValue(testUser({ id: 5, role: "manager" }));
    actorContext = actorWith([1]);
    expect(await boardAt()).not.toContain("Bob");
    const sheet = await csvAt();
    expect(sheet).toContain("Alice");
    expect(sheet).not.toContain("Bob");
    expect(loadIssuesCached).toHaveBeenCalledTimes(1);
  });

  it("Export: an out-of-scope search term does not reveal the person either", async () => {
    await team.GET(withWindow(""));
    currentUser.mockResolvedValue(testUser({ id: 5, role: "manager" }));
    actorContext = actorWith([1]);
    const res = await exporter.GET(new NextRequest(`${withWindow("/export").url}&search=bob`));
    expect(await res.text()).not.toContain("Bob");
  });

  it("an account with no scope and an empty roster is told the roster is empty, not that its scope matches nobody", async () => {
    loadIssuesCached.mockResolvedValue({ value: { issues, mode: "jira_table_history" as const, latestCreatedDate: "2026-12-31" }, refreshed: true, version: 1 });
    currentUser.mockResolvedValue(testUser({ id: 5, role: "manager" }));
    actorContext = { ...actorWith([]), roster: testRoster({}) };
    const body = await (await team.GET(withWindow(""))).json();
    expect(body.data).toEqual([]);
    expect(body.meta.empty_reason).toBe("roster_empty");
    expect(body.meta.message).toMatch(/roster is empty/);
    // an account WITH an empty scope keeps the old explanation
    currentUser.mockResolvedValue(testUser({ id: 6, role: "manager", performanceJiraUserIdsScope: "[]" }));
    expect((await (await team.GET(withWindow(""))).json()).meta.empty_reason).toBe("scope_empty");
  });
});
