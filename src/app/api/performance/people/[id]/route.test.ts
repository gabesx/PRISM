import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { createPrismaMock } from "@/test/harness";
import {
  testCfg,
  testIssue,
  testJiraUser,
  testRoster,
  testUser,
} from "@/lib/performance/test-fixtures";
import type { ActorContext } from "@/lib/performance/actor";

/**
 * The People page BFF. Two things are worth pinning here:
 *
 *  1. the §2.4 gate, same as every other person-scoped read; and
 *  2. the reason this route exists — the page used to cost four or five full
 *     `loadIssues` passes and two whole-team trend builds. If a future edit
 *     reintroduces a second issue load, or lets the team's rows back into the
 *     payload, the last two tests fail.
 */

const db = createPrismaMock();
let actorContext: ActorContext;

vi.mock("@/lib/db", () => ({ prisma: db.prisma, syncDb: () => db.prisma }));
vi.mock("@/lib/settings", () => ({
  getSetting: async () => 3,
  getCacheVersion: async () => 1,
}));
vi.mock("@/lib/performance/actor", () => ({ loadActorContext: async () => actorContext }));
vi.mock("@/lib/performance/confluence", () => ({
  isConfluenceEnabled: async () => false,
  getAtlassianSiteCreds: async () => null,
  loadConfluencePersonPageList: async () => ({ created: [], updated: [] }),
}));

const loadIssuesCached = vi.fn();
vi.mock("@/lib/performance/issues", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/performance/issues")>()),
  loadIssuesCached: (...args: unknown[]) => loadIssuesCached(...args),
}));

vi.mock("@/lib/performance/visibility", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/performance/visibility")>()),
  isSelfJiraUser: async () => false,
}));

const currentUser = vi.fn();
vi.mock("@/lib/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth")>()),
  getCurrentUser: () => currentUser(),
}));

const { GET } = await import("./route");

const ALICE = testJiraUser({ id: 1, name: "Alice", jiraAccountId: "acc-alice" });
const BOB = testJiraUser({ id: 2, name: "Bob", jiraAccountId: "acc-bob" });

function actorWithScope(visibleIds: number[] | null): ActorContext {
  return {
    // TTL 0 keeps `cached` out of the way — each test sees a real build.
    cfg: testCfg({ cacheMinutesUserDetail: 0 }),
    jiraUsers: [ALICE, BOB],
    roster: testRoster({ 1: "Backend", 2: "Backend" }),
    visibleIds,
  };
}

/** Grouped-count rows for the SCM trend build, one bucket for two logins. */
const TREND_COUNTS = [
  { login: "alice", bucket: new Date("2026-07-06T00:00:00Z"), prs_merged: 2, commits: 5, tasks_closed: 0, comments: 1 },
  { login: "bob", bucket: new Date("2026-07-06T00:00:00Z"), prs_merged: 9, commits: 9, tasks_closed: 9, comments: 9 },
];

const call = (id = "1", range = "start_date=2026-07-06&end_date=2026-07-12") =>
  GET(new NextRequest(`http://localhost/api/performance/people/${id}?${range}`), {
    params: Promise.resolve({ id }),
  });

beforeEach(() => {
  db.reset();
  loadIssuesCached.mockReset();
  currentUser.mockReset();
  currentUser.mockResolvedValue(testUser({ role: "admin" }));
  actorContext = actorWithScope(null);

  loadIssuesCached.mockResolvedValue({
    value: {
      issues: [
        testIssue({
          issueKey: "AF-1",
          assigneeId: 1,
          assigneeName: "Alice",
          createdDate: "2026-07-07",
          updatedDate: "2026-07-08",
        }),
      ],
      mode: "jira_table_history",
      latestCreatedDate: "2026-07-07",
    },
    refreshed: false,
    version: 1,
  });

  db.on("squadRosterMember.findFirst", { id: 11, name: "Alice", division: "Backend", githubLogin: "alice" });
  db.on("squadRosterMember.findMany", [
    { id: 11, name: "Alice", division: "Backend", githubLogin: "alice" },
    { id: 12, name: "Bob", division: "Backend", githubLogin: "bob" },
  ]);
  db.on("scmActivity.findMany", []);
  db.on("scmActivity.aggregate", { _max: { occurredAt: new Date("2026-07-12T00:00:00Z") } });
  db.on("scmSyncRun.findFirst", null);
  db.on("personLeaveDay.findMany", []);
  // One mock for three different raw queries — the per-person trend counts are
  // the only one that selects prs_merged.
  db.on("$queryRaw", (sql: { strings?: string[] }) =>
    (sql?.strings ?? []).join(" ").includes("prs_merged") ? TREND_COUNTS : []
  );
});

describe("GET /api/performance/people/[id] — access", () => {
  it("403s an unauthenticated caller", async () => {
    currentUser.mockResolvedValue(null);
    expect((await call()).status).toBe(403);
  });

  it("403s a role without access_performance", async () => {
    currentUser.mockResolvedValue(testUser({ role: "user" }));
    expect((await call()).status).toBe(403);
  });

  it("404s a person outside the actor's §2.4 scope", async () => {
    actorContext = actorWithScope([2]); // Bob only
    expect((await call("1")).status).toBe(404);
  });

  it("404s an unknown jira user id", async () => {
    expect((await call("999")).status).toBe(404);
  });

  it("422s an invalid or inverted date range", async () => {
    expect((await call("1", "end_date=2026-07-12")).status).toBe(422);
    expect((await call("1", "start_date=2026-07-12&end_date=2026-07-06")).status).toBe(422);
  });
});

describe("GET /api/performance/people/[id] — one payload, one issue load", () => {
  it("returns every section the page renders", async () => {
    const body = await (await call()).json();
    expect(body.success).toBe(true);
    expect(body.issues.map((i: { issue_key: string }) => i.issue_key)).toEqual(["AF-1"]);
    expect(body).toMatchObject({
      period: { start_date: "2026-07-06", end_date: "2026-07-12" },
      cycle_time: { count: expect.any(Number) },
      rework: { reopened: 0, rework: 0 },
      reported: { items: [], attribution: "eng_union" },
    });
    expect(body.activity.series).toHaveProperty("jira");
    expect(body.trends).toHaveProperty("github");
  });

  // The whole point of the route: the four endpoints it replaced each ran this.
  it("loads the issue set exactly once, spanning the previous window", async () => {
    await call();
    expect(loadIssuesCached).toHaveBeenCalledTimes(1);
    const [, start, end] = loadIssuesCached.mock.calls[0];
    expect(start).toBe("2026-06-29"); // the equally-sized window before 07-06
    expect(end).toBe("2026-07-12");
  });

  it("filters merged cycle-time PRs by this person's GitHub login at the database", async () => {
    await call();
    const prReads = db.calls.filter((c) => c.key === "scmActivity.findMany");
    const cycleTimeRead = prReads.find((c) => {
      const where = (c.args[0] as { where?: { authorHandle?: unknown; state?: string } })?.where;
      return where?.state === "merged";
    });
    expect(cycleTimeRead).toBeDefined();
    expect((cycleTimeRead?.args[0] as { where: { authorHandle: unknown } }).where.authorHandle).toEqual({
      equals: "alice",
      mode: "insensitive",
    });
  });

  it("attaches the viewer-scoped people switcher after the shared cache", async () => {
    const body = await (await call()).json();
    expect(body.people).toEqual([
      { id: 1, name: "Alice" },
      { id: 2, name: "Bob" },
    ]);
  });

  it("returns this person's trend row only, not the team's", async () => {
    const body = await (await call()).json();
    expect(body.trends.github).toMatchObject({ key: "alice" });
    expect(JSON.stringify(body.trends)).not.toContain("bob");
  });

  // A non-engineering actor viewing a Jira-only page gets no SCM sections,
  // matching the 403s the old trends/dashboard endpoints returned them.
  it("omits the engineering sections for a non-leadership role", async () => {
    currentUser.mockResolvedValue(
      testUser({ role: "user", extraPermissions: JSON.stringify(["access_performance"]) })
    );
    const body = await (await call()).json();
    expect(body.success).toBe(true);
    expect(body.trends).toEqual({ github: null, jira: null });
    expect(body.dashboard).toBeNull();
  });

  // Egress fix: the cache key used to include the viewer's own id, so two
  // admins viewing the same person+range each rebuilt the whole page. TTL 0
  // (the fixture default) skips caching entirely, so this test needs its own
  // actor context with a real TTL. Targets Alice (id 1) — the next test
  // targets Bob (id 2) instead of reusing this exact cache key, since the
  // memory cache is a module-level singleton shared across `it` blocks.
  it("shares one build across two different actors viewing the same person+range", async () => {
    actorContext = { ...actorWithScope(null), cfg: testCfg({ cacheMinutesUserDetail: 15 }) };

    currentUser.mockResolvedValue(testUser({ id: 1, role: "admin" }));
    await call("1");
    currentUser.mockResolvedValue(testUser({ id: 2, role: "admin" }));
    await call("1");

    expect(loadIssuesCached).toHaveBeenCalledTimes(1);
  });

  // Sharing the build must not leak engineering sections to a non-eng viewer
  // just because an eng viewer's request happened to populate the cache first.
  it("still gates engineering sections per-viewer when the build is shared", async () => {
    actorContext = { ...actorWithScope(null), cfg: testCfg({ cacheMinutesUserDetail: 15 }) };

    currentUser.mockResolvedValue(testUser({ id: 3, role: "admin" }));
    const engBody = await (await call("2")).json(); // target Bob
    currentUser.mockResolvedValue(
      testUser({ id: 4, role: "user", extraPermissions: JSON.stringify(["access_performance"]) })
    );
    const nonEngBody = await (await call("2")).json();

    // (squadRosterMember.findFirst is a static mock — always resolves to
    // Alice's roster row regardless of target — so this only checks the
    // section is populated for the eng viewer, not which login it names.)
    expect(engBody.trends.github).not.toBeNull();
    expect(nonEngBody.trends).toEqual({ github: null, jira: null });
    expect(nonEngBody.dashboard).toBeNull();
    // Same underlying build both times — only one issue load for both requests.
    expect(loadIssuesCached).toHaveBeenCalledTimes(1);
  });
});
