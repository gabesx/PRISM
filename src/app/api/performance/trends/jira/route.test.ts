import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { testCfg, testIssue, testJiraUser, testRoster, testUser } from "@/lib/performance/test-fixtures";
import type { ActorContext } from "@/lib/performance/actor";
import { createPrismaMock } from "@/test/harness";

vi.useFakeTimers({ toFake: ["Date"] });
vi.setSystemTime(new Date(2026, 10, 20, 12));

const db = createPrismaMock();
vi.mock("@/lib/db", () => ({ prisma: db.prisma }));
vi.mock("@/lib/settings", () => ({ getSetting: async () => undefined, setSetting: async () => undefined }));
let actorContext: ActorContext;
vi.mock("@/lib/performance/actor", () => ({ loadActorContext: async () => actorContext }));
vi.mock("@/lib/performance/cache", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/performance/cache")>()),
  cached: async (_k: string, _t: number, _r: boolean, build: () => Promise<unknown>) => ({ value: await build(), refreshed: false, version: "t" }),
}));
vi.mock("@/lib/performance/issues", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/performance/issues")>()),
  loadIssuesCached: async () => ({ value: { issues: [testIssue({ issueKey: "AF-1", assigneeId: 1, statusName: "Done", resolutionDate: "2026-11-10" })], mode: "m", latestCreatedDate: null }, refreshed: false }),
}));
const currentUser = vi.fn();
vi.mock("@/lib/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth")>()),
  getCurrentUser: () => currentUser(),
}));

const { GET } = await import("./route");
const call = () => GET(new NextRequest("http://localhost/api/performance/trends/jira?start_date=2026-10-01&end_date=2026-11-20"));

beforeEach(() => {
  db.reset();
  actorContext = { cfg: testCfg(), jiraUsers: [testJiraUser({ id: 1, name: "Alice" })], roster: testRoster({ 1: "Engineering" }), visibleIds: null };
});

// The People trendline has its own admin/manager-only route; this one feeds /performance/trends and must keep serving supervisors.
describe("existing /api/performance/trends/jira keeps its access rules", () => {
  it.each([["admin", 200], ["manager", 200], ["supervisor", 200], ["user", 403]])("role %s -> %s", async (role, status) => {
    currentUser.mockResolvedValue(testUser({ role: role as never }));
    expect((await call()).status).toBe(status);
  });
  it("no session -> 403", async () => {
    currentUser.mockResolvedValue(null);
    expect((await call()).status).toBe(403);
  });
});
